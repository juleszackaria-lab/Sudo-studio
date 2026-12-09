/**
 * SUDO STUDIO - DevOps Automation Panel
 * Generates: Dockerfile, docker-compose, GitHub Actions, GitLab CI, Kubernetes
 * Works LOCALLY - no backend required. Detects project stack from workspace.
 * Also has AI-powered generation via runtime port 6000.
 */
const vscode = require('vscode');
const { note: noteJournal } = require('../utils/panelJournal'); // P58-3: marqueur de composant
const { guardSnippet } = require('../utils/webviewGuard');
const bf = require('../utils/backendFallback'); // P30(d)
const axios  = require('axios');
const path   = require('path');
const fs     = require('fs');
const { exec } = require('child_process');
const crypto = require('crypto');
const os = require('os'); // P34(c): temp diff file
const { appendAudit } = require('../utils/auditLog');
const { getBackendService } = require('../services/BackendService'); // D1 : execution reelle

// -- P34: GitHub Actions per-stack pipelines (test + build + gated docker) --
// Setup = toolchain + clean install. Test = checks + tests. Build = package.
// Families: node (nodejs/react/vue), nextjs (strict build), python
// (flask/django), javaMaven/javaGradle, flutter, generic (green TODO).
function sanitizeDockerTag(name) {
    const t = String(name || 'app').toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
    return t || 'app';
}

function pickJavaBuildTool(hasPom, hasGradle) {
    if (hasGradle && !hasPom) return 'gradle';
    return 'maven';
}

function ghaFamily(stack, buildTool) {
    if (['nodejs', 'react', 'vue'].includes(stack)) return 'node';
    if (stack === 'nextjs') return 'nextjs';
    if (['python', 'flask', 'django'].includes(stack)) return 'python';
    if (stack === 'java') return buildTool === 'gradle' ? 'javaGradle' : 'javaMaven';
    if (stack === 'flutter') return 'flutter';
    return 'generic';
}

const GHA_SETUP = {
    node: `      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci`,
    python: `      - name: Setup Python
        uses: actions/setup-python@v5
        with:
          python-version: '3.11'
          cache: 'pip'

      - name: Install dependencies
        run: |
          pip install --upgrade pip
          if [ -f requirements.txt ]; then pip install -r requirements.txt; fi`,
    javaMaven: `      - name: Setup Java
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'
          cache: 'maven'`,
    javaGradle: `      - name: Setup Java
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'
          cache: 'gradle'`,
    flutter: `      - name: Setup Flutter
        uses: subosito/flutter-action@v2
        with:
          channel: 'stable'
          cache: true

      - name: Install dependencies
        run: flutter pub get`,
    generic: ``,
};

const GHA_TEST = {
    node: `      - name: Lint
        run: npm run lint --if-present

      - name: Test
        run: npm test --if-present`,
    python: `      - name: Lint (errors only)
        run: |
          pip install -q ruff
          ruff check . --select E,F

      - name: Test
        run: |
          if [ -d tests ] || [ -d test ]; then pip install -q pytest && python -m pytest -q; else echo "no tests directory - skipping"; fi`,
    javaMaven: `      - name: Verify
        run: mvn -B -ntp verify`,
    javaGradle: `      - name: Build and test
        run: gradle build --no-daemon`,
    flutter: `      - name: Analyze
        run: flutter analyze

      - name: Test
        run: flutter test`,
    generic: `      - name: Stack steps
        run: echo "TODO - add this stack checks (template is green by default)"`,
};

const GHA_BUILD = {
    node: `      - name: Build
        run: npm run build --if-present`,
    nextjs: `      - name: Build
        run: npm run build`,
    python: `      - name: Build package
        run: |
          if [ -f pyproject.toml ] || [ -f setup.py ]; then pip install -q build && python -m build; else echo "no build metadata - skipping"; fi`,
    javaMaven: `      - name: Package
        run: mvn -B -ntp package -DskipTests`,
    javaGradle: `      - name: Assemble
        run: gradle assemble --no-daemon`,
    flutter: `      - name: Build web release
        run: flutter build web --release`,
    generic: `      - name: Stack build
        run: echo "TODO - add this stack build (template is green by default)"`,
};

class DevOpsPanel {
    static currentPanel = undefined;

    constructor(panel, extensionUri) {
        this.panel = panel;
        this.extensionUri = extensionUri;
        this.disposables = [];
        this.projectInfo = null;

        this.panel.webview.html = this.getHtmlContent();
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.panel.webview.onDidReceiveMessage(m => this.handleMessage(m), null, this.disposables);

        // Auto-detect project
        setTimeout(() => this.detectProject(), 300);
    }

    static createOrShow(extensionUri) {
        if (DevOpsPanel.currentPanel) {
            DevOpsPanel.currentPanel.panel.reveal();
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'sudoDevOps', '🚀 DevOps Automation',
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        DevOpsPanel.currentPanel = new DevOpsPanel(panel, extensionUri);
    }

    async handleMessage(msg) {
        try { noteJournal('devops', msg); } catch (_) { /* journal jamais bloquant */ }
        // P30(d): static form, zero backend dependency (AI-gen errors already
        // handled locally); snippet + routing only, no auto-probe that could cry wolf.
        if (bf.handlePanelMessage(this.panel, msg, () => {})) return;
        switch (msg.type) {
            case 'generateDockerfile':   await this.generateDockerfile(msg.opts); break;
            case 'generateCompose':      await this.generateCompose(msg.opts); break;
            case 'generateGithubActions': await this.generateGithubActions(msg.opts); break;
            case 'generateGitlabCI':     await this.generateGitlabCI(msg.opts); break;
            case 'generateKubernetes':   await this.generateKubernetes(msg.opts); break;
            case 'generateNginx':        await this.generateNginx(msg.opts); break;
            case 'openFile': {
                // Validate filePath: must be string, no path_traversal sequences or control chars
                if (typeof msg.filePath !== 'string') return;
                if (/(\.\.|[\x00-\x1f])/.test(msg.filePath)) return;
                await this.openFile(msg.filePath); break;
            }
            case 'refreshProject':       await this.detectProject(); break;
            case 'aiGenerate':           await this.aiGenerate(msg.prompt, msg.fileType); break;
            // D1 : EXECUTION REELLE (backend). Rien n'est lance sans approbation.
            case 'execRefresh':          await this.execRefresh(); break;
            case 'execPlan':             await this.execPlan(msg); break;
            case 'execApprove':          await this.execApprove(msg); break;
            case 'execRead':             await this.execRead(msg); break;
            case 'execAnalyze':          await this.execAnalyze(); break;
            case 'execK8s':              await this.execK8s(); break;
            case 'execRunLog':           await this.execRunLog(msg); break;
        }
    }

    // ── Project Detection ───────────────────────────────────────────────────
    async detectProject() {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            this.panel.webview.postMessage({ type: 'noWorkspace' });
            return;
        }
        const root = folder.uri.fsPath;
        const info = { root, name: path.basename(root), stack: 'unknown', port: 3000 };

        const exists = f => fs.existsSync(path.join(root, f));

        if (exists('package.json')) {
            let pkg = {};
            try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* malformed JSON — skip */ }
            const deps = { ...pkg.dependencies, ...pkg.devDependencies };
            if (deps['next']) { info.stack = 'nextjs'; info.port = 3000; }
            else if (deps['react']) { info.stack = 'react'; info.port = 3000; }
            else if (deps['vue']) { info.stack = 'vue'; info.port = 8080; }
            else if (deps['express'] || deps['fastify'] || deps['hapi']) { info.stack = 'nodejs'; info.port = 3000; }
            else { info.stack = 'nodejs'; info.port = 3000; }
            info.packageName = pkg.name;
            info.startScript = pkg.scripts?.start || 'node index.js';
            info.buildScript = pkg.scripts?.build;
        } else if (exists('requirements.txt') || exists('Pipfile') || exists('pyproject.toml')) {
            if (exists('manage.py')) { info.stack = 'django'; info.port = 8000; }
            else if (exists('app.py') || exists('main.py')) { info.stack = 'flask'; info.port = 5000; }
            else { info.stack = 'python'; info.port = 8000; }
        } else if (exists('go.mod')) {
            info.stack = 'go'; info.port = 8080;
        } else if (exists('pom.xml') || exists('build.gradle') || exists('build.gradle.kts')) {
            info.stack = 'java'; info.port = 8080;
            info.buildTool = pickJavaBuildTool(exists('pom.xml'), exists('build.gradle') || exists('build.gradle.kts'));
        } else if (exists('Cargo.toml')) {
            info.stack = 'rust'; info.port = 8080;
        } else if (exists('pubspec.yaml')) {
            info.stack = 'flutter'; info.port = 80;
        }

        this.projectInfo = info;
        this.panel.webview.postMessage({ type: 'projectDetected', info });
    }

    // ── Dockerfile Generator ────────────────────────────────────────────────
    async generateDockerfile(opts = {}) {
        const info = this.projectInfo || { stack: 'nodejs', port: 3000, startScript: 'node index.js' };
        const stack = opts.stack || info.stack;
        const port  = opts.port  || info.port;

        const templates = {
            nodejs: `# Node.js Application
FROM node:20-alpine AS base
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
EXPOSE ${port}
CMD ["node", "${info.startScript?.replace('node ', '') || 'index.js'}"]`,

            nextjs: `# Next.js Application
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
EXPOSE ${port}
CMD ["npm", "start"]`,

            react: `# React Application (static build)
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/build /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]`,

            flask: `# Flask Application
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE ${port}
CMD ["python", "app.py"]`,

            django: `# Django Application
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN python manage.py collectstatic --noinput
EXPOSE ${port}
CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:${port}"]`,

            python: `# Python Application
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE ${port}
CMD ["python", "main.py"]`,

            go: `# Go Application
FROM golang:1.21-alpine AS build
WORKDIR /app
COPY go.* .
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o main .

FROM alpine:latest
RUN apk --no-cache add ca-certificates
WORKDIR /root/
COPY --from=build /app/main .
EXPOSE ${port}
CMD ["./main"]`,

            java: `# Java Application (Spring Boot)
FROM eclipse-temurin:21-jdk AS build
WORKDIR /app
COPY . .
RUN ./mvnw package -DskipTests

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app/target/*.jar app.jar
EXPOSE ${port}
CMD ["java", "-jar", "app.jar"]`,

            rust: `# Rust Application
FROM rust:1.75-alpine AS build
WORKDIR /app
COPY . .
RUN cargo build --release

FROM alpine:latest
WORKDIR /app
COPY --from=build /app/target/release/app .
EXPOSE ${port}
CMD ["./app"]`,

            flutter: `# Flutter Web Application
FROM cirrusci/flutter:stable AS build
WORKDIR /app
COPY . .
RUN flutter pub get
RUN flutter build web --release

FROM nginx:alpine
COPY --from=build /app/build/web /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]`
        };

        const content = templates[stack] || templates.nodejs;
        await this.writeFile('Dockerfile', content, 'dockerfile');
    }

    // ── docker-compose Generator ────────────────────────────────────────────
    async generateCompose(opts = {}) {
        const info = this.projectInfo || { name: 'app', stack: 'nodejs', port: 3000 };
        const svcName = (info.packageName || info.name || 'app').toLowerCase().replace(/[^a-z0-9]/g, '-');
        const port = opts.port || info.port;

        const content = `version: '3.9'

services:
  ${svcName}:
    build: .
    ports:
      - "${port}:${port}"
    environment:
      - NODE_ENV=production
    restart: unless-stopped
    networks:
      - app-network
    volumes:
      - app-data:/app/data
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:${port}/health"]
      interval: 30s
      timeout: 10s
      retries: 3

  ${opts.withDB ? `postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: appdb
      POSTGRES_USER: admin
      POSTGRES_PASSWORD: \${DB_PASSWORD:-changeme}
    volumes:
      - postgres-data:/var/lib/postgresql/data
    networks:
      - app-network

  redis:
    image: redis:7-alpine
    networks:
      - app-network` : '# Uncomment to add PostgreSQL and Redis\n  # postgres: ...\n  # redis: ...'}

networks:
  app-network:
    driver: bridge

volumes:
  app-data:
  ${opts.withDB ? 'postgres-data:' : '# app-volumes here'}
`;
        await this.writeFile('docker-compose.yml', content, 'yaml');
    }

    // ── GitHub Actions Generator ────────────────────────────────────────────
    // -- GitHub Actions Generator (P34: one REAL pipeline per stack) --
    // The "on" trigger is QUOTED ("on":): unquoted it parses as boolean true
    // under YAML 1.1 and the editor schema flags the file ("!" marker).
    async generateGithubActions(opts = {}) {
        const info = this.projectInfo || { stack: 'nodejs', port: 3000 };
        const stack = opts.stack || info.stack;
        const appName = sanitizeDockerTag(info.name);
        let buildTool = opts.buildTool || info.buildTool;
        if (stack === 'java' && !buildTool) {
            try {
                const root = info.root || '';
                buildTool = pickJavaBuildTool(
                    !!root && fs.existsSync(path.join(root, 'pom.xml')),
                    !!root && (fs.existsSync(path.join(root, 'build.gradle')) ||
                        fs.existsSync(path.join(root, 'build.gradle.kts'))));
            } catch (_) { buildTool = 'maven'; }
        }
        const fam = ghaFamily(stack, buildTool);
        const setupKey = fam === 'nextjs' ? 'node' : fam;
        const setup = GHA_SETUP[setupKey];
        const testSteps = GHA_TEST[setupKey];
        const buildStep = GHA_BUILD[fam];
        const withSetup = setup ? setup + '\n\n' : '';

        const content = `name: CI/CD Pipeline

"on":
  push:
    branches: [main, develop]
  pull_request:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4

${withSetup}${testSteps}

  build:
    needs: test
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4

${withSetup}${buildStep}

  docker:
    needs: build
    runs-on: ubuntu-latest
    if: github.ref == 'refs/heads/main'
    env:
      HAS_DOCKERHUB: \${{ secrets.DOCKERHUB_USERNAME }}
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Docker Hub secrets missing - publish skipped
        if: env.HAS_DOCKERHUB == ''
        run: echo "Set DOCKERHUB_USERNAME + DOCKERHUB_TOKEN repo secrets to enable publish"

      - name: Login to Docker Hub
        if: env.HAS_DOCKERHUB != ''
        uses: docker/login-action@v3
        with:
          username: \${{ secrets.DOCKERHUB_USERNAME }}
          password: \${{ secrets.DOCKERHUB_TOKEN }}

      - name: Build and push Docker image
        if: env.HAS_DOCKERHUB != ''
        uses: docker/build-push-action@v5
        with:
          context: .
          push: true
          tags: |
            \${{ secrets.DOCKERHUB_USERNAME }}/${appName}:latest
            \${{ secrets.DOCKERHUB_USERNAME }}/${appName}:\${{ github.sha }}
`;
        await this.writeFile('.github/workflows/ci-cd.yml', content, 'yaml', true);
    }

    // ── GitLab CI Generator ─────────────────────────────────────────────────
    async generateGitlabCI(opts = {}) {
        const info = this.projectInfo || { stack: 'nodejs' };
        const content = `stages:
  - test
  - build
  - deploy

variables:
  DOCKER_IMAGE: \${CI_REGISTRY_IMAGE}:\${CI_COMMIT_SHORT_SHA}

test:
  stage: test
  image: node:20-alpine
  script:
    - npm ci
    - npm test --if-present
  cache:
    paths:
      - node_modules/

build:
  stage: build
  image: docker:24
  services:
    - docker:24-dind
  before_script:
    - docker login -u \$CI_REGISTRY_USER -p \$CI_REGISTRY_PASSWORD \$CI_REGISTRY
  script:
    - docker build -t \$DOCKER_IMAGE .
    - docker push \$DOCKER_IMAGE
  only:
    - main

deploy:
  stage: deploy
  script:
    - echo "Add deployment steps here"
  only:
    - main
  environment:
    name: production
`;
        await this.writeFile('.gitlab-ci.yml', content, 'yaml');
    }

    // ── Kubernetes Generator ─────────────────────────────────────────────────
    async generateKubernetes(opts = {}) {
        const info = this.projectInfo || { name: 'app', port: 3000 };
        const appName = (info.name || 'app').toLowerCase().replace(/[^a-z0-9-]/g, '-');
        const port    = info.port || 3000;

        const content = `# Kubernetes Deployment
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${appName}
  labels:
    app: ${appName}
spec:
  replicas: 2
  selector:
    matchLabels:
      app: ${appName}
  template:
    metadata:
      labels:
        app: ${appName}
    spec:
      containers:
        - name: ${appName}
          image: your-registry/${appName}:latest
          ports:
            - containerPort: ${port}
          resources:
            requests:
              memory: "128Mi"
              cpu: "250m"
            limits:
              memory: "512Mi"
              cpu: "500m"
          livenessProbe:
            httpGet:
              path: /health
              port: ${port}
            initialDelaySeconds: 30
            periodSeconds: 10
          env:
            - name: NODE_ENV
              value: production
---
apiVersion: v1
kind: Service
metadata:
  name: ${appName}-service
spec:
  selector:
    app: ${appName}
  ports:
    - protocol: TCP
      port: 80
      targetPort: ${port}
  type: ClusterIP
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: ${appName}-ingress
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
spec:
  rules:
    - host: your-domain.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${appName}-service
                port:
                  number: 80
`;
        await this.writeFile('k8s/deployment.yaml', content, 'yaml', true);
    }

    // ── Nginx Config ────────────────────────────────────────────────────────
    async generateNginx(opts = {}) {
        const port = (this.projectInfo?.port || 3000);
        const content = `server {
    listen 80;
    server_name your-domain.com;

    # Redirect HTTP to HTTPS
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl http2;
    server_name your-domain.com;

    ssl_certificate     /etc/ssl/certs/your-cert.pem;
    ssl_certificate_key /etc/ssl/private/your-key.pem;

    # Proxy to app
    location / {
        proxy_pass http://localhost:${port};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_cache_bypass \$http_upgrade;
    }

    # Static files cache
    location ~* \\.(jpg|jpeg|png|gif|ico|css|js)\$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN";
    add_header X-XSS-Protection "1; mode=block";
    add_header X-Content-Type-Options "nosniff";
}
`;
        await this.writeFile('nginx.conf', content, 'nginx');
    }

    // ── AI-powered generation ───────────────────────────────────────────────
    async aiGenerate(prompt, type) {
        this.panel.webview.postMessage({ type: 'aiGenerating', fileType: type });
        try {
            const r = await axios.post('http://127.0.0.1:6000/infer', {
                message: prompt, max_tokens: 512
            }, { timeout: 60000 });
            const content = r.data.reply || '';
            // Extract code block if present
            const codeMatch = content.match(/```[\w]*\n([\s\S]*?)```/);
            const code = codeMatch ? codeMatch[1] : content;
            this.panel.webview.postMessage({ type: 'aiResult', content: code, fileType: type });
            appendAudit('DEVOPS_AI_GENERATE', `AI ${type || 'generic'}: ${code.length} chars received`, { result: code ? 'ok' : 'empty', verified: code.length > 0 });
        } catch (e) {
            // Never expose raw axios/system error messages — they can contain internal IPs or stack traces
            const isOffline = e.code === 'ECONNREFUSED';
            const isTimeout = e.code === 'ECONNABORTED' || (e.message || '').includes('timeout');
            // TASK 4a: runtime up but no model loaded (503 no_model_loaded).
            const isNoModel = e.response && e.response.status === 503;
            const friendly = isNoModel
                ? 'Aucun modele charge. Ouvrez le panneau Runtime & Models pour charger un modele.'
                : isOffline
                ? 'Le modèle IA n\'est pas démarré. Lancez d\'abord le Runtime dans le panneau Runtime.'
                : isTimeout
                    ? 'La génération a pris trop de temps. Réessayez avec une demande plus courte.'
                    : 'Génération IA indisponible. Vérifiez que le Runtime est actif (port 6000).';
            this.panel.webview.postMessage({ type: 'aiError', text: friendly });
            appendAudit('DEVOPS_AI_GENERATE', `AI ${type || 'generic'} failed (${isNoModel ? 'no-model' : isOffline ? 'offline' : isTimeout ? 'timeout' : 'error'})`, { result: 'error', verified: false });
        }
    }

    // ── File writing ─────────────────────────────────────────────────────────
    async writeFile(relativePath, content, lang, mkdir = false) {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            vscode.window.showWarningMessage('Aucun workspace ouvert');
            return;
        }

        // Path traversal prevention: resolve and jail-check against workspace root
        const wsRoot = folder.uri.fsPath;
        const fullPath = path.resolve(wsRoot, relativePath);
        if (!fullPath.startsWith(wsRoot + path.sep) && fullPath !== wsRoot) {
            // path_traversal attempt detected — silently abort
            vscode.window.showWarningMessage('Chemin invalide — écriture refusée.');
            return;
        }

        // Create directories if needed
        if (mkdir) {
            fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        }

        // Check if file exists (P34(c): identical = no-op; else show the
        // diff BEFORE asking - never blind-overwrite an existing file).
        if (fs.existsSync(fullPath)) {
            const existing = fs.readFileSync(fullPath, 'utf8');
            if (existing === content) {
                vscode.window.showInformationMessage(`${relativePath} est deja a jour.`);
                this.panel.webview.postMessage({ type: 'fileUpToDate', file: relativePath });
                return;
            }
            const tmpNew = path.join(os.tmpdir(), 'sudo-devops-' + path.basename(fullPath) + '.new');
            fs.writeFileSync(tmpNew, content, 'utf8');
            try {
                await vscode.commands.executeCommand('vscode.diff',
                    vscode.Uri.file(fullPath), vscode.Uri.file(tmpNew),
                    `${relativePath} (existant / nouveau)`);
            } catch (_) { /* diff view is best-effort; confirmation still applies */ }
            const answer = await vscode.window.showWarningMessage(
                `${relativePath} existe deja (diff affiche). Ecraser ?`,
                'Oui', 'Annuler'
            );
            try { fs.unlinkSync(tmpNew); } catch (_) {}
            if (answer !== 'Oui') {
                this.panel.webview.postMessage({ type: 'fileCancelled', file: relativePath });
                return;
            }
        }

        // TASK 7: write + post-condition (re-read and compare hash) - failures are explicit.
        let evidence;
        try {
            fs.writeFileSync(fullPath, content, 'utf8');
            const back = fs.readFileSync(fullPath, 'utf8');
            if (back !== content) throw new Error('verify-mismatch');
            evidence = { bytes: Buffer.byteLength(back, 'utf8'), sha256: crypto.createHash('sha256').update(back, 'utf8').digest('hex') };
        } catch {
            this.panel.webview.postMessage({ type: 'fileError', file: relativePath });
            vscode.window.showErrorMessage(`Echec d'ecriture : ${relativePath} - verifiez les permissions.`);
            appendAudit('DEVOPS_WRITE_FILE', `${relativePath}: write or verify failed`, { result: 'error', verified: false });
            return;
        }

        // Open file in editor
        const doc = await vscode.workspace.openTextDocument(fullPath);
        await vscode.window.showTextDocument(doc);

        this.panel.webview.postMessage({
            type: 'fileGenerated',
            file: relativePath,
            fullPath,
            evidence
        });

        appendAudit('DEVOPS_WRITE_FILE', `${relativePath} (${evidence.bytes} B, sha256 ${evidence.sha256.slice(0, 12)}...)`, { result: 'ok', verified: true });
        vscode.window.showInformationMessage(
            `✅ ${relativePath} généré avec succès!`,
            'Voir le fichier'
        ).then(sel => {
            if (sel === 'Voir le fichier') vscode.workspace.openTextDocument(fullPath).then(d => vscode.window.showTextDocument(d));
        });
    }

    async openFile(filePath) {
        try {
            const doc = await vscode.workspace.openTextDocument(filePath);
            await vscode.window.showTextDocument(doc);
        } catch (e) {}
    }

    dispose() {
        DevOpsPanel.currentPanel = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            const d = this.disposables.pop();
            if (d) d.dispose();
        }
    }

    // ── D1 : EXECUTION REELLE ───────────────────────────────────────────────
    devopsCwd() {
        const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        return folder ? folder.uri.fsPath : null;
    }

    execError(e) {
        const b = e && e.response && e.response.data;
        const texte = (b && b.error) ? String(b.error) : String((e && e.message) || e);
        this.panel.webview.postMessage({ type: 'execError', text: texte });
    }

    async execRefresh() {
        const cwd = this.devopsCwd();
        try {
            const b = getBackendService();
            const t = await b.devopsTools(true);
            let runs = [];
            try { const h = await b.devopsRuns(15); runs = (h && h.runs) || []; } catch (_) { runs = []; }
            this.panel.webview.postMessage({ type: 'execState', tools: (t && t.tools) || {},
                runs, cwd, platform: (t && t.platform) || null });
        } catch (e) {
            // Backend injoignable : le panneau reste utilisable (generation
            // locale), seule la partie EXECUTION est indisponible. On le dit
            // sans crier "erreur".
            this.panel.webview.postMessage({ type: 'execState', tools: {}, runs: [], offline: true });
        }
    }

    async execPlan(msg) {
        const cwd = this.devopsCwd();
        if (!cwd) { this.panel.webview.postMessage({ type: 'execError', text: 'Ouvrez un dossier de projet.' }); return; }
        const params = Object.assign({ cwd }, msg.params || {});
        try {
            const b = getBackendService();
            const r = await b.devopsPlan(msg.op, params);
            if (!r || !r.success || !r.plan) {
                this.panel.webview.postMessage({ type: 'execError', text: 'Plan refuse : ' + ((r && r.error) || 'raison inconnue') });
                return;
            }
            this.panel.webview.postMessage({ type: 'execPlan', plan: r.plan, label: msg.label || msg.op });
        } catch (e) { this.execError(e); }
    }

    async execApprove(msg) {
        try {
            const b = getBackendService();
            const r = await b.devopsExecute(msg.plan);
            this.panel.webview.postMessage({ type: 'execResult', result: r });
            await this.execRefresh();
        } catch (e) { this.execError(e); }
    }

    async execRead(msg) {
        const cwd = this.devopsCwd();
        try {
            const b = getBackendService();
            let r;
            if (msg.kind === 'composeConfig') {
                r = await b.devopsComposeConfig({ cwd, file: (msg.params && msg.params.file) || 'docker-compose.yml' });
            } else {
                r = await b.devopsRead(msg.kind, Object.assign({ cwd }, msg.params || {}));
            }
            this.panel.webview.postMessage({ type: 'execReadResult', kind: msg.kind,
                text: String((r && (r.stdout || r.stderr || r.error)) || ''), ok: !!(r && r.success) });
        } catch (e) { this.execError(e); }
    }

    async execAnalyze() {
        const cwd = this.devopsCwd();
        try {
            const b = getBackendService();
            const r = await b.devopsDockerfileAnalyze({ cwd });
            this.panel.webview.postMessage({ type: 'execAnalyze', data: r });
        } catch (e) { this.execError(e); }
    }

    async execK8s() {
        const cwd = this.devopsCwd();
        try {
            const b = getBackendService();
            const r = await b.devopsK8s({ cwd });
            this.panel.webview.postMessage({ type: 'execK8s', data: r });
        } catch (e) { this.execError(e); }
    }

    async execRunLog(msg) {
        try {
            const b = getBackendService();
            const r = await b.devopsRunDetail(msg.runId, 200);
            this.panel.webview.postMessage({ type: 'execLog', run: r });
        } catch (e) { this.execError(e); }
    }

    getHtmlContent() {
        return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>DevOps Automation</title>
<style>
/* ─── SUDO STUDIO DARK THEME ─────────────────────────────────── */
:root {
    --ss-bg: #0d1117; --ss-card-bg: #161b22; --ss-border: #21262d;
    --ss-btn-green: #2ea043; --ss-btn-blue: #1f6feb;
    --ss-text: #e6edf3; --ss-text-muted: #7d8590;
    --vscode-editor-background: #0d1117;
    --vscode-editor-foreground: #e6edf3;
    --vscode-sideBar-background: #161b22;
    --vscode-panel-border: #21262d;
    --vscode-editorWidget-background: #161b22;
    --vscode-button-background: #2ea043;
    --vscode-button-foreground: #ffffff;
    --vscode-button-secondaryBackground: #21262d;
    --vscode-button-secondaryForeground: #e6edf3;
    --vscode-input-background: #0d1117;
    --vscode-input-foreground: #e6edf3;
    --vscode-input-border: #21262d;
    --vscode-focusBorder: #1f6feb;
    --vscode-descriptionForeground: #7d8590;
}
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);min-height:100vh}
#header{background:var(--vscode-sideBar-background);border-bottom:1px solid var(--vscode-panel-border);padding:14px 18px;display:flex;align-items:center;justify-content:space-between}
#header h1{font-size:17px;font-weight:600}
.btn{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:none;padding:8px 15px;border-radius:6px;cursor:pointer;font-size:13px;font-weight:500;transition:opacity .2s;white-space:nowrap}
.btn:hover{opacity:.85} .btn:disabled{opacity:.4;cursor:not-allowed}
.btn-sec{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
.btn-sm{padding:5px 10px;font-size:12px}
#content{padding:16px 18px;display:flex;flex-direction:column;gap:16px}
.project-bar{background:var(--vscode-sideBar-background);border:1px solid var(--vscode-panel-border);border-radius:8px;padding:12px 14px;display:flex;align-items:center;gap:10px}
.stack-badge{padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600;background:rgba(99,102,241,.2);color:#818cf8}
.section{background:var(--vscode-sideBar-background);border:1px solid var(--vscode-panel-border);border-radius:10px;padding:14px 16px}
.section-title{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:var(--vscode-descriptionForeground);margin-bottom:12px}
.gen-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
.gen-card{background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-panel-border);border-radius:8px;padding:12px;cursor:pointer;transition:border-color .2s,transform .2s;text-align:center}
.gen-card:hover{border-color:var(--vscode-focusBorder);transform:translateY(-2px)}
.gen-card .icon{font-size:28px;margin-bottom:6px}
.gen-card .name{font-size:13px;font-weight:600;margin-bottom:3px}
.gen-card .desc{font-size:11px;color:var(--vscode-descriptionForeground)}
.gen-card.busy{opacity:.6;cursor:not-allowed}
#aiSection{display:flex;gap:8px;margin-top:12px}
#aiInput{flex:1;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border);border-radius:6px;padding:8px 10px;font-size:13px;font-family:inherit}
#aiInput:focus{outline:none;border-color:var(--vscode-focusBorder)}
#statusMsg{padding:8px 12px;border-radius:6px;font-size:12px;margin-top:8px;display:none}
#statusMsg.show{display:block}
#statusMsg.success{background:rgba(76,175,80,.1);color:#4caf50;border:1px solid rgba(76,175,80,.3)}
#statusMsg.error{background:rgba(244,67,54,.1);color:#f44336;border:1px solid rgba(244,67,54,.3)}
#statusMsg.info{background:rgba(33,150,243,.1);color:#2196f3;border:1px solid rgba(33,150,243,.3)}
::-webkit-scrollbar{width:6px}::-webkit-scrollbar-thumb{background:var(--vscode-scrollbarSlider-background);border-radius:3px}
</style>
</head>
<body>
${guardSnippet()}
<div id="header">
    <div>
        <h1>🚀 DevOps Automation</h1>
        <div style="font-size:11px;color:var(--vscode-descriptionForeground);margin-top:2px">Génération automatique de fichiers DevOps</div>
    </div>
    <button class="btn btn-sec btn-sm" onclick="vscPost({type:'refreshProject'})">🔍 Détecter Projet</button>
</div>

<div id="content">
    <!-- Project info -->
    <div class="project-bar" id="projectBar">
        <span style="font-size:18px">📁</span>
        <div style="flex:1">
            <div id="projectName" style="font-weight:600;font-size:13px">Aucun workspace ouvert</div>
            <div id="projectPath" style="font-size:11px;color:var(--vscode-descriptionForeground)">Ouvrez un dossier dans VSCode</div>
        </div>
        <span class="stack-badge" id="stackBadge">?</span>
    </div>

    <div id="statusMsg"></div>

    <!-- Docker Section -->
    <div class="section">
        <div class="section-title">🐳 Docker</div>
        <div class="gen-grid">
            <div class="gen-card" onclick="generate('generateDockerfile', {}, this)">
                <div class="icon">🐳</div>
                <div class="name">Dockerfile</div>
                <div class="desc">Image optimisée multi-stage selon votre stack</div>
            </div>
            <div class="gen-card" onclick="generate('generateCompose', {}, this)">
                <div class="icon">🔧</div>
                <div class="name">docker-compose.yml</div>
                <div class="desc">Services, volumes, réseaux configurés</div>
            </div>
            <div class="gen-card" onclick="generate('generateCompose', {withDB:true}, this)">
                <div class="icon">🗄️</div>
                <div class="name">compose + DB</div>
                <div class="desc">Avec PostgreSQL + Redis inclus</div>
            </div>
            <div class="gen-card" onclick="generate('generateNginx', {}, this)">
                <div class="icon">⚡</div>
                <div class="name">nginx.conf</div>
                <div class="desc">Reverse proxy avec SSL, cache, headers</div>
            </div>
        </div>
    </div>

    <!-- CI/CD Section -->
    <div class="section">
        <div class="section-title">⚙️ CI/CD Pipelines</div>
        <div class="gen-grid">
            <div class="gen-card" onclick="generate('generateGithubActions', {}, this)">
                <div class="icon">🐙</div>
                <div class="name">GitHub Actions</div>
                <div class="desc">Test → Build → Deploy automatique</div>
            </div>
            <div class="gen-card" onclick="generate('generateGitlabCI', {}, this)">
                <div class="icon">🦊</div>
                <div class="name">GitLab CI/CD</div>
                <div class="desc">Pipeline .gitlab-ci.yml complet</div>
            </div>
        </div>
    </div>

    <!-- Kubernetes Section -->
    <div class="section">
        <div class="section-title">☸️ Kubernetes</div>
        <div class="gen-grid">
            <div class="gen-card" onclick="generate('generateKubernetes', {}, this)">
                <div class="icon">☸️</div>
                <div class="name">k8s/deployment.yaml</div>
                <div class="desc">Deployment + Service + Ingress complet</div>
            </div>
        </div>
    </div>

    <!-- D1 : EXECUTION REELLE (backend, approbation obligatoire) -->
    <div class="section">
        <div class="section-title">&#9654; Executer (backend, avec approbation)</div>
        <div id="execTools" style="font-size:11px;color:var(--vscode-descriptionForeground);margin-bottom:10px">
            Outils : detection en cours...
        </div>
        <div class="gen-grid">
            <div class="gen-card" onclick="execPlanDocker()">
                <div class="icon">&#128295;</div>
                <div class="name">Construire l'image</div>
                <div class="desc">Plan affiche, puis construction reelle</div>
            </div>
            <div class="gen-card" onclick="execRead('images')">
                <div class="icon">&#128230;</div>
                <div class="name">Images</div>
                <div class="desc">docker images (lecture)</div>
            </div>
            <div class="gen-card" onclick="execRead('ps')">
                <div class="icon">&#128225;</div>
                <div class="name">Conteneurs</div>
                <div class="desc">docker ps -a (lecture)</div>
            </div>
            <div class="gen-card" onclick="execRead('composeConfig')">
                <div class="icon">&#9989;</div>
                <div class="name">Valider compose</div>
                <div class="desc">docker compose config (aucun lancement)</div>
            </div>
            <div class="gen-card" onclick="vscPost({type:'execAnalyze'})">
                <div class="icon">&#128269;</div>
                <div class="name">Analyser le Dockerfile</div>
                <div class="desc">Constats deterministes + diff propose</div>
            </div>
            <div class="gen-card" onclick="vscPost({type:'execK8s'})">
                <div class="icon">&#9784;</div>
                <div class="name">Contextes Kubernetes</div>
                <div class="desc">Contexte courant et liste blanche</div>
            </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:10px">
            <input id="execTarget" placeholder="cible de deploiement (ex. local)" style="flex:1" />
            <button class="btn btn-sm" onclick="execDeploy()">Preparer le deploiement</button>
            <button class="btn btn-sm" onclick="vscPost({type:'execRefresh'})">Rafraichir</button>
        </div>
        <div id="execPlanBox" style="display:none;margin-top:12px;border:1px solid var(--vscode-panel-border);border-radius:8px;padding:10px"></div>
        <div id="execOut" style="display:none;margin-top:10px;background:var(--vscode-textCodeBlock-background);padding:10px;border-radius:6px;font-family:monospace;font-size:11px;max-height:220px;overflow:auto;white-space:pre-wrap"></div>
        <div id="execHistoryWrap" style="margin-top:14px">
            <div class="section-title" style="font-size:11px">Historique des executions</div>
            <div id="execHistory" style="font-size:11px;color:var(--vscode-descriptionForeground)">aucune execution</div>
        </div>
        <div id="execLogBox" style="display:none;margin-top:10px;background:var(--vscode-textCodeBlock-background);padding:10px;border-radius:6px;font-family:monospace;font-size:11px;max-height:240px;overflow:auto;white-space:pre-wrap"></div>
    </div>

    <!-- AI Generate Section -->
    <div class="section">
        <div class="section-title">🤖 Génération IA Personnalisée</div>
        <div style="font-size:12px;color:var(--vscode-descriptionForeground);margin-bottom:10px">
            Décrivez ce que vous voulez générer. Nécessite le runtime IA (port 6000).
        </div>
        <div id="aiSection">
            <input id="aiInput" placeholder="Ex: Génère un Dockerfile optimisé pour une app FastAPI avec Uvicorn..." />
            <button class="btn btn-sm" onclick="aiGen()">🤖 Générer</button>
        </div>
        <div id="aiResult" style="display:none;margin-top:10px;background:var(--vscode-textCodeBlock-background);padding:10px;border-radius:6px;font-family:monospace;font-size:11px;max-height:300px;overflow:auto;white-space:pre-wrap"></div>
    </div>
</div>

<script>
const vscode = acquireVsCodeApi();
window.__sudoBackendInit && window.__sudoBackendInit(vscode);
function vscPost(m) { vscode.postMessage(m); }

// ---- D1 : execution reelle (plan -> approbation -> execution) --------------
var __plan = null;
function execShow(text) {
    var d = document.getElementById('execOut');
    if (!d) return;
    d.style.display = 'block';
    d.textContent = text;
}
function execRenderPlan(plan, label) {
    __plan = plan;
    var box = document.getElementById('execPlanBox');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var titre = document.createElement('div');
    titre.style.fontWeight = '600';
    titre.textContent = 'Plan : ' + (label || plan.action) + ' (rien n a encore ete execute)';
    box.appendChild(titre);
    var cmd = document.createElement('div');
    cmd.style.fontFamily = 'monospace';
    cmd.style.fontSize = '11px';
    cmd.style.margin = '8px 0';
    cmd.textContent = plan.command.tool + ' ' + (plan.command.args || []).join(' ');
    box.appendChild(cmd);
    var d = document.createElement('div');
    d.style.fontSize = '11px';
    d.textContent = (plan.summary || '') +
        (plan.ports && plan.ports.length ? ' | ports : ' + plan.ports.join(', ') : '') +
        (plan.volumes && plan.volumes.length ? ' | volumes : ' + plan.volumes.join(', ') : '') +
        (plan.removes && plan.removes.length ? ' | SUPPRIME : ' + plan.removes.join(', ') : '') +
        ' | approbation unique, valable jusqu a ' + plan.expires_at;
    box.appendChild(d);
    var btn = document.createElement('button');
    btn.className = 'btn btn-sm';
    btn.style.marginTop = '8px';
    btn.textContent = 'Approuver et executer';
    btn.onclick = function () { vscPost({ type: 'execApprove', plan: __plan }); box.style.display = 'none'; };
    box.appendChild(btn);
    var annuler = document.createElement('button');
    annuler.className = 'btn btn-sm';
    annuler.style.marginLeft = '8px';
    annuler.textContent = 'Annuler';
    annuler.onclick = function () { __plan = null; box.style.display = 'none'; execShow('Operation annulee : rien n a ete execute.'); };
    box.appendChild(annuler);
    box.style.display = 'block';
}
function execPlanDocker() {
    var nom = (document.getElementById('projectPath') && document.getElementById('projectPath').textContent) || 'app';
    var tag = (nom.trim() || 'app').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') + ':local';
    vscPost({ type: 'execPlan', op: 'docker.build', label: 'Construire l image', params: { tag: tag } });
}
function execDeploy() {
    var el = document.getElementById('execTarget');
    var cible = (el && el.value ? el.value : '').trim();
    if (!cible) { execShow('Indiquez l identifiant de la cible (declaree dans targets.json).'); return; }
    vscPost({ type: 'execPlan', op: 'deploy', label: 'Deploiement ' + cible, params: { targetId: cible } });
}
function execRead(kind) { vscPost({ type: 'execRead', kind: kind }); }

window.addEventListener('message', function (ev) {
    var m = ev.data || {};
    if (m.type === 'execState') {
        var t = m.tools || {};
        var noms = Object.keys(t);
        var d = document.getElementById('execTools');
        if (d && m.offline) {
            d.textContent = 'Backend injoignable : execution indisponible. La generation de fichiers ci-dessus fonctionne sans backend.';
        } else if (d) {
            d.textContent = noms.length
                ? 'Outils : ' + noms.map(function (k) {
                    return k + ' = ' + (t[k].present ? (t[k].version || 'present') : 'absent');
                }).join(' | ')
                : 'Aucun outil DevOps detecte.';
        }
        var h = document.getElementById('execHistory');
        if (h) {
            while (h.firstChild) h.removeChild(h.firstChild);
            var runs = m.runs || [];
            if (!runs.length) h.textContent = 'aucune execution';
            runs.forEach(function (r) {
                var ligne = document.createElement('div');
                ligne.style.cursor = 'pointer';
                ligne.style.margin = '2px 0';
                ligne.textContent = (r.at || '') + ' - ' + (r.tool || '') + ' ' +
                    ((r.args || []).join(' ')).slice(0, 80) + ' -> ' +
                    (r.running ? 'en cours' : (r.ok ? 'OK' : 'ECHEC (' + r.exitCode + ')'));
                ligne.onclick = function () { vscPost({ type: 'execRunLog', runId: r.id }); };
                h.appendChild(ligne);
            });
        }
    } else if (m.type === 'execPlan') {
        execRenderPlan(m.plan, m.label);
    } else if (m.type === 'execResult') {
        var r = m.result || {};
        var lignes = [];
        lignes.push('Resultat : ' + (r.success ? 'OK' : 'ECHEC') +
            (r.exitCode !== undefined ? ' (code ' + r.exitCode + ')' : ''));
        if (r.health) lignes.push('Sante : ' + (r.health.ok ? 'OK' : 'ECHEC'));
        if (r.rollback) lignes.push('Retour arriere : ' +
            (r.rollback.executed ? (r.rollback.ok ? 'execute' : 'ECHEC') : 'non defini'));
        if (r.stdout) lignes.push(String(r.stdout).slice(-2000));
        if (r.error) lignes.push(r.error);
        execShow(lignes.join(String.fromCharCode(10)));
    } else if (m.type === 'execReadResult') {
        execShow(String(m.text || '').slice(-4000) || '(sortie vide)');
    } else if (m.type === 'execAnalyze') {
        var a = m.data || {};
        var lignes = ['Score Dockerfile : ' + (a.score !== undefined ? a.score : '?') + '/100'];
        (a.findings || []).forEach(function (f) { lignes.push('- [' + f.severity + '] ' + f.message); });
        if (a.proposal && a.proposal.diff) lignes.push('', 'Diff propose :', a.proposal.diff);
        if (a.proposal && a.proposal.refused) lignes.push('', 'Aucune correction : ' + a.proposal.refused);
        execShow(lignes.join(String.fromCharCode(10)));
    } else if (m.type === 'execK8s') {
        var k = m.data || {};
        var out = ['Contexte courant : ' + (k.current || 'aucun')];
        (k.contexts || []).forEach(function (c) {
            out.push('- ' + c.name + (c.allowed ? ' [autorise]' : ' [hors liste blanche]') + (c.production ? ' [PRODUCTION]' : ''));
        });
        if (k.note) out.push('', k.note);
        if (!(k.contexts || []).length && k.error) out.push('', 'kubectl : ' + k.error);
        execShow(out.join('' + String.fromCharCode(10) + ''));
    } else if (m.type === 'execLog') {
        var box = document.getElementById('execLogBox');
        if (box) {
            var run = m.run || {};
            var NL = String.fromCharCode(10);
            box.style.display = 'block';
            var parts = ['Run ' + (run.runId || '') + (run.live ? ' (en cours)' : '')];
            parts.push(run.stdout || '(aucune sortie)');
            if (run.stderr) parts.push('--- stderr ---' + NL + run.stderr);
            box.textContent = parts.join(NL);
        }
    } else if (m.type === 'execError') {
        execShow('Erreur : ' + (m.text || 'inconnue'));
    }
});
vscPost({ type: 'execRefresh' });

function generate(type, opts, el) {
    // FIX: event.currentTarget is null in inline onclick — use passed element or event.target
    const card = el || (typeof event !== 'undefined' && event ? (event.currentTarget || event.target) : null);
    if (card) {
        card.classList.add('busy');
        setTimeout(() => card.classList.remove('busy'), 3000);
    }
    vscPost({ type, opts: opts || {} });
}

function aiGen() {
    const prompt = document.getElementById('aiInput').value.trim();
    if (!prompt) return;
    showStatus('🤖 Génération en cours...', 'info');
    document.getElementById('aiResult').style.display = 'none';
    vscPost({ type: 'aiGenerate', prompt, fileType: 'generic' });
}

function showStatus(msg, type) {
    const el = document.getElementById('statusMsg');
    el.textContent = msg;
    el.className = 'show ' + type;
    setTimeout(() => el.classList.remove('show'), 6000);
}

window.addEventListener('message', ev => {
    const m = ev.data;
    switch(m.type) {
        case 'projectDetected': {
            const i = m.info;
            document.getElementById('projectName').textContent = i.name || 'Projet';
            document.getElementById('projectPath').textContent = i.root || '';
            document.getElementById('stackBadge').textContent = i.stack || '?';
            break;
        }
        case 'noWorkspace':
            document.getElementById('projectName').textContent = 'Aucun workspace ouvert';
            document.getElementById('stackBadge').textContent = '?';
            break;
        case 'fileGenerated':
            showStatus('✅ ' + m.file + ' généré avec succès!', 'success');
            break;
        case 'fileCancelled':
            showStatus('ℹ️ Annulé: ' + m.file, 'info');
            break;
        case 'fileUpToDate':
            showStatus('Deja a jour: ' + m.file, 'info');
            break;
        case 'aiGenerating':
            showStatus('🤖 Génération IA...', 'info');
            break;
        case 'aiResult': {
            const box = document.getElementById('aiResult');
            box.textContent = m.content;
            box.style.display = 'block';
            showStatus('✅ Résultat IA généré', 'success');
            break;
        }
        case 'aiError':
            showStatus('❌ Erreur IA: ' + m.text + ' — Assurez-vous que le runtime est lancé', 'error');
            break;
    }
});
</script>
${bf.webviewSnippet()}
</body>
</html>`;
    }
}

module.exports = { DevOpsPanel };
