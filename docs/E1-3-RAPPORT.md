# E1-3 - Tracabilite du paquet, script de recette, package

Etape 3/3 du mode agent. Le defaut de depart, rappele par l utilisateur :

```
# commit: agent=inconnu backend=inconnu runtime=inconnu | manifest=absent
```

Autrement dit : **impossible de savoir quel code tourne sur le PC de l
utilisateur**. Cette etape livre la chaine complete (manifeste -> paquet ->
journal -> export de diagnostics) et le script de recette qui la verifie sur
le poste.

- Date des mesures : 2026-09-24 (machine Linux, Node v20.20.2).
- Statut global : **PARTIEL**. Le code et les preuves locales sont la ; **le
  push, les runs CI et l installateur Windows ne peuvent pas etre produits
  depuis cette machine** (aucun remote, aucun jeton GitHub, aucun Windows, et
  la copie de travail ne contient pas `.github/`). Voir section 5.

---

## 1. Manifeste de build : ce qui est fait et prouve

### 1.1 Ce que le packager ecrit

`scripts/ci/build-manifest.ps1` ecrit `<build>/build-manifest.json` a chaque
package. Champs E1-3 ajoutes (les autres existaient) :

```json
{
  "version": "5.0.0",
  "date": "2026-09-24T...Z",
  "built_at": "2026-09-24T...Z",
  "sudo_studio_commit": "40 caracteres",
  "components": {
    "agent":   { "commit": "<40>", "path": "sudo-agent/src/server.js", "sha256": "<64>" },
    "backend": { "commit": "<40>", "sha256": "<64>", "run_id": "...", "equivalent_to": null },
    "runtime": { "commit": "<40>", "sha256": "<64>", "run_id": "...", "touch": "...", "equivalent_to": null },
    "extension": { "commit": "<40>", "version": "...", "sha256": "<64>" },
    "editor":  { "version": "1.97.2", "product": "Sudo Studio", "sha256": "<64>" }
  }
}
```

Le script **relit** ce qu il vient d ecrire et refuse le paquet

- si `components.agent/backend/runtime.commit` n est pas un SHA **complet de
  40 caracteres** (`^[0-9a-f]{40}$`),
- si `built_at` n est pas une date ISO,
- si `sudo_studio_commit` n est pas un SHA complet.

### 1.1bis Correction (lue dans le depot packager, 2026-09-24)

Le packager **ne se sert pas** de `installer.iss` du depot : l etape 17 de
`03-package.yml` **genere** son propre `installer.iss`
(`Source: "build\SudoStudio\*"`, `recursesubdirs`). Consequence honnete :

- mon garde `#if !FileExists(...) #error` dans `installer.iss` du depot
  **ne protege pas le paquet reel** (il protege les builds manuels) ;
- le manifeste est bien ecrit dans `build\SudoStudio` (etape 16b, avant ISCC)
  et bien embarque par le `*` recursif : c est pourquoi la fumee du dernier run
  vert (46983824140) passe `build-manifest` et `build-manifest-log`.

Le garde utile est donc prepare cote packager :
`patches/03-package-manifest-guard.patch` (ligne `[Files]` explicite + refus si
le manifeste manque avant ISCC). Voir `docs/E1-3-ETAT-GITHUB.md` section 4.

### 1.2 Le paquet ne peut plus exister sans manifeste

`installer.iss` :

- **garde de compilation** (le paquet ne se construit pas sans manifeste) :

```
#if !FileExists(AddBackslash(SourcePath) + "build-manifest.json")
  #error build-manifest.json absent du dossier de build : lancer scripts/ci/build-manifest.ps1 avant ISCC
#endif
```

- **livraison explicite a la racine** (le manifeste ne depend plus du filtre
  `.*`) :

```
Source: "build-manifest.json"; DestDir: "{app}"; flags: ignoreversion
```

### 1.3 La fumee echoue si le manifeste manque ou est incomplet

`scripts/smoke/smoke-install.ps1` (fumee du paquet installe) exige desormais,
en plus de ce qu elle faisait : un SHA complet de 40 caracteres pour `agent`,
`backend`, `runtime` et pour `sudo_studio_commit`, et une date `built_at`.
Le controle de presence existait deja ; il est conserve.

Nouveau verificateur portable, executable sans Windows :
`scripts/ci/verify-build-manifest.js` (exit 1 des le premier ecart). Il est
utilise par la suite `test-e1-3.js`.

### 1.4 Ce que voit l utilisateur (preuve executee)

Agent demarre **dans un dossier en forme de paquet** (manifeste compris), puis
`agent.log` relu :

```
# commit: agent=30121bb7d947a6e7475dc118079324ba9d73a654 backend=10e08a419e850eba1ebba18fdd28eb7ec1b7e8ba runtime=d92c6a81b2ff50096bcda80885427d1f59a25b5f | source=30121bb7d947a6e7475dc118079324ba9d73a654 | manifest=/home/user/pkg-e1-3/build-manifest.json
# build-manifest: present | version=5.0.0 | composants=5 | sha256 agent=2f2debd80b873b6f backend=2f2debd80b873b6f runtime=24b305c2bb43a4ec extension=d1a182ad6f84e3a7
```

Et **sans** manifeste (cas du paquet casse), le journal ne ment pas :

```
# commit: agent=inconnu backend=inconnu runtime=inconnu | ... | manifest=absent
```

(controle `5d` de `test-e1-3.js`).

**Export Diagnostics** : `build.json` porte le manifeste du paquet et
`versions.json` dit `manifeste present` / `manifeste absent`
(`sudo-ai-extension/src/utils/diagExport.js`). La suite `p21` a ete mise a jour
pour reconnaitre `build.json` (elle datait d avant P73-D).

---

## 2. Script de recette sur le PC de l utilisateur

Deux fichiers, une seule logique :

| Fichier | Role | Execute ici ? |
|---|---|---|
| `scripts/e1/e1-recette.js` | moteur : demarre l **agent DU PAQUET** par le vrai client du produit (`AgentServer` + `AgentEngine`), joue les 16 phrases sur une **copie** du projet, mesure tout, ecrit le JSON | **oui** (voir tableau ci-dessous) |
| `scripts/agent-e1.ps1` | enveloppe Windows : trouve le paquet, trouve un Node (celui du paquet d abord, `ELECTRON_RUN_AS_NODE=1`, sinon le PATH), lance le moteur, ajoute la RAM libre, ecrit le fichier du **Bureau** | **non** (pas de Windows ici) |

Les 16 phrases, telles quelles (accents compris, ecrits en `\uXXXX` pour rester
ASCII dans les sources) :

```
supprime le dossier github / supprime le fichier recette-notes.txt / efface docs
annule le run / fais un audit de securite / analyse le projet
lance le system doctor / qu est-ce qui manque / montre le pipeline CI
quel est mon environnement / montre les erreurs recentes / quelle licence
que sais-tu faire / 1+1 font combien / combien font 2+298 / Explique ce projet
```

### 2.1 Resultat reel (paquet en forme de paquet installe, backend reel lance)

| # | Phrase | Duree | Appels modele | Statut | Texte affiche | Disque |
|---|---|---|---|---|---|---|
| 01 | supprime le dossier github | 944 ms | 0 | TERMINE | `le dossier ".github" et ses 1 fichier(s) ne sont plus sur le disque` | `-.github/` |
| 02 | supprime le fichier recette-notes.txt | 922 ms | 0 | TERMINE | `"recette-notes.txt" n'est plus sur le disque (verifie)` | `-recette-notes.txt` |
| 03 | efface docs | 919 ms | 0 | TERMINE | `le dossier "docs" et ses 0 fichier(s) ne sont plus sur le disque` | `-docs/` |
| 04 | annule le run | 20 ms | 0 | TERMINE | `Annule : 3 cible(s) restauree(s) ("docs", "recette-notes.txt", ".github")` | tout restaure |
| 05 | fais un audit de securite | 36 ms | 0 | TERMINE | `score 100/100, 0 secret, 0 dependance vulnerable` | - |
| 06 | analyse le projet | 22 ms | 0 | TERMINE | `Project Analysis : 7 fichier(s), 14 ligne(s)` | - |
| 07 | lance le system doctor | 161 ms | 0 | TERMINE | `System Doctor : score 67/100. Manquants : Docker, AI Runtime...` | - |
| 08 | qu est-ce qui manque | 134 ms | 0 | TERMINE | idem doctor (meme route) | - |
| 09 | montre le pipeline CI | 20 ms | 0 | PARTIEL | `fonction non incluse dans votre edition (devops) - edition community` | - |
| 10 | quel est mon environnement | 18 ms | 0 | PARTIEL | `fonction non incluse dans votre edition (environment) - edition community` | - |
| 11 | montre les erreurs recentes | 20 ms | 0 | TERMINE | `Journaux ERROR : 0 ligne(s) trouvee(s)` | - |
| 12 | quelle licence | 19 ms | 0 | TERMINE | `Edition : community (backend (reelle))` | - |
| 13 | que sais-tu faire | 20 ms | 0 | TERMINE | aide numerotee depuis le registre (20 capacites) | - |
| 14 | 1+1 font combien | 24 ms | 0 | TERMINE | `Resultat : 1+1 = 2` | - |
| 15 | combien font 2+298 | 21 ms | 0 | TERMINE | `Resultat : 2+298 = 300` | - |
| 16 | Explique ce projet | 45 503 ms | n/a | ECHEC | `Aucune reponse du moteur dans le delai : ce tour est reste bloque (modele ou runtime absent)` | - |

**Verdict du script : `PASS : aucune phrase traitee par le moteur n a appele le
modele`.** Les 15 phrases moteur sont a **0 appel modele** ; la 16e exige un
modele et echoue honnetement sur cette machine (aucun runtime installe), ce qui
est le comportement attendu : aucun faux modele n a ete mis en place.

Chaque tour est trace dans le journal du paquet, par exemple :

```
chemin rapide | intention=delete | resolu=ok | appelsModele=0 | total=0.5ms
audit deterministe (sans modele) | score=100
calcul deterministe...
```

### 2.2 Ce que le fichier du Bureau contient

Par phrase : phrase, duree (ms), appels modele, statut, texte affiche, etat du
disque (`-` supprime / `+` ajoute, dossiers marques `/`), ligne de journal
prouvante, SHA de build lu dans le paquet, `built_at`, RAM libre, ctx effectif.
En tete : le paquet, le manifeste complet, l en-tete du journal de l agent.

---

## 3. Ecarts reveles par la recette, et corriges (point 4)

| # | Ecart constate en executant la recette | Correction |
|---|---|---|
| 1 | **10 phrases du moteur attendaient jusqu a 180 s** quand le runtime local n est pas la (analyse, doctor, environnement, journaux, licence, extensions, runtime, gestion centralisee, aide, calculs) : le serveur refusait/attendait le fournisseur AVANT de laisser parler le moteur | `p70/fast.js` : `isLocalOnly()` reconnait maintenant les domaines de plateforme (registre + `platform-route`), les capacites sans cible et les calculs. Ces tours repondent en 18-160 ms, 0 appel modele |
| 2 | `quel est mon environnement` : **401** puis `backend injoignable`. L agent n avait **aucun jeton** pour le backend local | `AgentServer` transmet `SUDO_BACKEND_TOKEN` lu dans `<state>/backend/token` (le fichier que le backend cree au premier demarrage) et pose `SUDO_BACKEND_URL` par defaut |
| 3 | `quelle licence` : `Edition : inconnue (impossible (backend injoignable))` - la route `/api/platform/edition` demandee par l agent **n existait pas** dans le backend. Consequence : `featureAllowed()` laissait tout passer, donc **les limites d edition n etaient jamais appliquees** sur une installation reelle | nouvelle route `backend/routes/platform.routes.js` (`GET /api/platform/edition`) montee dans `server.js`. Verifie : `{"edition":"community","features":{"devops":false,"environment":false,...}}` et, cote agent, `Edition : community (backend (reelle))` |
| 4 | `p21` (bundle de diagnostics) refusait `build.json`, ajoute en P73-D et exige par E1-3 | suite mise a jour (le fichier est un livrable, pas un intrus) |
| 5 | Un manifeste absent n empechait pas de compiler l installateur | garde ISCC + ligne `[Files]` explicite + relecture par le packager + verificateur portable |

Non corrige (declare) : `p62 G2-c1` (" au-dela de la fenetre, l echec est
annonce ") echoue **aussi sans les changements E1-3** (verifie par `git stash`
puis re-execution) ; `p27/p29c/p30/p33` dependent de `.github/`, absent de cette
copie ; `p47`, `p64` sont des ecarts prealables (arbre de commandes, catalogue de
modeles).

---

## 4. CI : durees avant / apres

Mesure locale (pas un runner GitHub) du job **00-test-suite** equivalent :

| Element | Avant E1-3 | Apres E1-3 |
|---|---|---|
| `npm ci` (backend) | 4,5 s | 4,5 s |
| `node tests/run-all.js` | 76 suites / ~213 s | **79 suites / 235 s** |
| dont `test-e1-1.js` | - | 0,06 s |
| dont `test-e1-2.js` | - | 0,06 s |
| dont `test-e1-3.js` (nouvelle) | - | **9,1 s** |
| **cout ajoute** | - | **~9,3 s** (budget : < 60 s) |

Les jobs **01 (backend)**, **02 (runtime)** et le **packager** ne sont pas
mesurables ici : ils tournent sur des runners Windows (MSVC/Inno Setup) et la
copie de travail **ne contient pas `.github/`** (les workflows ont disparu avec
le snapshot ; ils existent bien dans le depot). Les modifications E1-3 n ajoutent
a ces jobs aucun travail lourd : une relecture JSON (~ms) cote packager, un
controle de compilation cote ISCC, des assertions cote fumee. **Rien n est
supprime** de l existant.

---

## 5. PARTIEL / NON PROUVE (declare, pas maquille)

1. **Push : impossible.** `git remote -v` est vide, aucun jeton GitHub n existe
   dans la session, et l app GitHub n est pas disponible ici
   (`list_connector_tools("github")` -> `unsupported`). Les commits sont donc
   **locaux**. Pour les pousser depuis le PC :

   ```powershell
   cd C:\chemin\vers\Sudo-studio
   git remote add origin https://github.com/juleszackaria-lab/Sudo-studio.git
   git bundle unbundle .\e1-3.bundle   # ou : git pull .\e1-3.bundle main
   git push origin main
   ```

2. **Package : non construit ici.** Il faut un runner Windows + le depot
   `sudo-studio-packager` (03-package.yml) et ses trois epingles
   (`SUDO_STUDIO_REF`, `BACKEND_RUN_ID`, `RUNTIME_RUN_ID`). Donc **pas d URL de
   run, pas de taille, pas de SHA256 d installateur, pas de SHA de manifeste
   reel** : je ne les invente pas. La commande exacte pour les obtenir est en
   section 6.
3. **`scripts/agent-e1.ps1` n a pas ete execute** (aucun Windows ici). Sa
   logique utile (16 phrases, copie du projet, mesures, verdict) est dans
   `scripts/e1/e1-recette.js`, qui **a ete execute** et dont la sortie est en
   section 2.1. L enveloppe est verifiee statiquement par `test-e1-3.js`
   (Desktop, choix du Node, 16 phrases).
4. **`build-manifest.ps1` et `smoke-install.ps1` n ont pas ete executes** (pas
   de PowerShell) : leurs regles nouvelles sont verifiees par lecture statique
   (`test-e1-3` 3a/3b/4a/4b) et par le verificateur portable qui, lui, tourne.
5. **Le paquet teste ici est synthetique** : c est un dossier en forme de paquet
   (code agent + extension + `build-manifest.json` a SHA 40). Il prouve la
   chaine de lecture, pas la provenance des SHA d un vrai build.

---

## 6. Sur ton PC : la commande a lancer

```powershell
# 1. le paquet installe (Sudo Studio ferme de preference)
cd C:\chemin\vers\Sudo-studio
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\agent-e1.ps1 `
    -Project "C:\chemin\vers\un\projet" `
    -InstallDir "C:\Program Files\Sudo Studio"

# 2. le resultat est ecrit sur le Bureau : SUDO-RECETTE-E1-<date>.txt
```

Et pour le paquet (cote depot packager) :

```
1. pousser sur main de Sudo-studio (voir 5.1) ;
2. attendre les runs 01 et 02 verts sur ce SHA ;
3. reporter SUDO_STUDIO_REF / BACKEND_RUN_ID / RUNTIME_RUN_ID dans 03-package.yml ;
4. lancer "SudoStudio Stable Build" sur main ;
5. dans le run : URL, taille de l installateur, SHA256 (Get-FileHash -Algorithm SHA256),
   SHA du manifeste, resultat de la fumee 06-smoke-installed.
```

---

## 7. Ce que cette etape ne garantit pas

- **Le modele de 1,5 B ne fait pas de developpement complexe.** Les 15 phrases
  de la recette sont traitees par le **moteur** ; des qu il faut ecrire du code
  non trivial, le modele est le chainon faible : modifications multi-fichiers,
  refactorings, choix d architecture.
- **Gros cahiers des charges** : au-dela de quelques milliers de tokens de
  consigne, un 1,5 B perd des contraintes. La recette ne teste que des consignes
  courtes ; elle ne prouve rien sur un cahier des charges long.
- **Appels d outils par le modele** : le petit modele en produit peu et mal
  (JSON d arguments invalide, tool call oublie). Le moteur compense pour les
  operations connues, pas pour une demande inedite.
- **Le manifeste prouve la PROVENANCE du code, pas son bon fonctionnement.** Un
  paquet dont les SHA sont justes peut quand meme mal tourner ; c est le role de
  la fumee et de la recette.
- **La recette tourne sur une COPIE** : elle ne prouve pas le comportement sur
  un projet contenant des modifications non commitees de l utilisateur.
- **Pas de test sur un paquet vraiment installe** : tout ce qui est ici a ete
  observe sur un dossier en forme de paquet, pas sur un `C:\Program Files\Sudo
  Studio` issu d un installateur signe.
