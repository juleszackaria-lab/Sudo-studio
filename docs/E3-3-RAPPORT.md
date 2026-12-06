# E3-3 - MODE AGENT, ETAPE 3 (3/3) : RECETTE FINALE SUR MON PC ET PACKAGE

Date : 2026-12-06
Reference : `main` de `Sudo-studio` = **`4cb5e4a994436bf07d1688d7cbf37dcdef59a51e`**
Paquet : packager `33f6a32`, run **`47701826266`** (succes)
Cadre : identique a E3-1 - budget CI mesure avant/apres (+1 min max), **rien de supprime**.

---

## 1. Ce qui est livre

| Fichier | Role |
| --- | --- |
| `scripts/e3/e3-final.js` | Moteur de recette (phases A/B/C/D), sortie JSON + console. C'est lui qui travaille ; le `.ps1` ne fait que l'appeler. |
| `scripts/e3/faux-fournisseur.js` | Faux runtime OpenAI local (`/health`, `/v1/models` avec `n_ctx`, `/v1/chat/completions` SSE + simple). Sert a repeter la recette sans modele reel. |
| `scripts/agent-final.ps1` | Enveloppe Windows (PowerShell 5.1, ASCII) : trouve l'installation, lance le moteur, ecrit le fichier de resultat sur le Bureau. |
| `backend/tests/test-e3-3.js` | Le test de la recette (23 verifications, 6 s). Fabrique un faux paquet, demarre le faux fournisseur, lance le driver comme le `.ps1`. |
| `docs/AGENT-FINAL.md` | Doc courte de l'agent : capacites (recopiees du registre), 5 profils de modele, limites connues, brancher un modele du client. |

Commandes :

```
node scripts/e3/e3-final.js --install <paquet> --project . --out <json> \
     [--provider '{"type":"local","baseUrl":"http://127.0.0.1:8080","model":"..."}'] \
     [--cap-ms 60000] [--sans-modele] [--phrases-only]

powershell -NoProfile -EP Bypass -File .\scripts\agent-final.ps1 \
     [-InstallDir <dir>] [-Project <copie>] [-Provider '{...}'] [-CapMs 60000] [-PhrasesOnly]

node scripts/e3/faux-fournisseur.js --port 7789 --nctx 4096 [--delai 0]
```

---

## 2. PROUVE ICI (execute, sortie reelle)

### 2.1 Duree CI - avant / apres, mesuree

| Workflow | Avant (`29e3639` / `9895cf6`) | Apres (`4cb5e4a`) | Ecart |
| --- | --- | --- | --- |
| 00 Test suite | `47696044494` = **295 s** | `47699874719` = **311 s** | **+16 s** |
| 01 Backend EXE | `47691592419` = 85 s | `47700504224` = **97 s** | +12 s |
| 02 Runtime | `47691594249` = 623 s | `47700506351` = **664 s** | +41 s |

Somme ajoutee au chemin critique : **+16 s** (le job 00 passe de 99 a 100 suites). Budget : +60 s max. **Aucune suite supprimee.**

Local, `node backend/tests/run-all.js` : **235 s / 99 suites / 0 failed** -> **244 s / 100 suites / 0 failed** (+9 s).

### 2.2 Le test de la recette

```
$ cd backend && node tests/test-e3-3.js
...
ok - D : plantage puis reprise, 14/14, aucun fichier refait
ok - resultat : profil de modele et ctx effectif renseignes
ok - resultat : verification sous 3 minutes

RESULTAT : 23 passed, 0 failed
```

### 2.3 La recette elle-meme (paquet factice `/tmp/fake-install`, projet `/tmp/e33proj`, faux fournisseur `:7792`)

```
=== E3-3 RECETTE FINALE ===
paquet    : /tmp/fake-install
manifeste : present=true version=1.0.0-e33-test agent=29e3639 backend=29e3639 runtime=29e3639
fournisseur: http://127.0.0.1:7792 modele=faux-e3-3
profil    : prudent (texte_guide)
RAM libre : 759 Mo / 1983 Mo
ctx effectif : 4096 jetons (sonde n_ctx=4096)
[A01] supprime le dossier .github
      941 ms | TERMINE | appelsModele=0 | disque -[".github/",".github/workflows/",".github/workflows/ci.yml"] +[]
      journal : ... [INFO ] [agent] [req-ac8726b8] chemin rapide | intention=delete | resolu=ok | appelsModele=0 | total=3.8ms
[A02] supprime le fichier recette-notes.txt
      922 ms | TERMINE | appelsModele=0 | disque -["recette-notes.txt"] +[]
...
[B] analyse sans modele : type=nextjs exigences=22 hors=2 | plan=14 fichiers
[B] execution : 523 ms | fichiers ecrits=14 | faits=14/14 | PASS : 14/14 fichiers ecrits ; jalon fait (Verifie : npm test passe (196 ms, 1 cycle(s)).)
[C] compteur : 1 MCP, 1 skill actif
[C] cherche dans les documents du projet le mot stock -> TERMINE (51 ms)
[C] @revue-cahier relis le cahier des charges de docs/stock.md -> TERMINE (72 ms)
[C] relis le cahier et rends les exigences avec leur statut -> TERMINE (36 ms)
[D] plantage simule : statut=incomplet faits=9/14
[D] reprise : 421 ms | {"statut":"termine","faits":"14/14","refaits":0,"deja_faits_avant":9} | PASS : plantage puis reprise, 14/14 fichiers, aucun refait
  A : PASS : les 15 phrases du moteur ont 0 appel modele
  B : PASS : 14/14 fichiers ecrits ; jalon fait (Verifie : npm test passe (196 ms, 1 cycle(s)).)
  C : PASS : 1 MCP, 1 skill actif ; outil MCP appele ; skill charge (mention + moteur)
  D : PASS : plantage puis reprise, 14/14 fichiers, aucun refait
duree totale : 5315 ms
```

Detail utile :
- les **16 phrases** sont jouees (A01..A16) ; **15 n'appellent aucun modele**, chacune avec duree, texte affiche, etat du disque (avant/apres) et **la ligne de journal prouvante** recopiee ;
- `1+1 font combien` -> `Resultat : 1+1 font combien = 2` (0 appel) ;
- `que sais-tu faire` -> liste tiree du **registre de capacites**, pas d'un texte en dur ;
- `Explique ce projet` -> resume deterministe, **0 appel modele** (voir PARTIEL 3.2) ;
- phase C : le MCP d'exemple est **reellement appele** (l'outil repond "Extensions MCP disponibles : 1. MCP documents (local)") et le skill est **choisi par le moteur** (mention + `skill_utilise`), en **deux tours** ;
- phase D : coupure en milieu de chantier a **9/14**, reprise -> **14/14, refaits=0** (aucun fichier deja fait n'est reecrit).

### 2.4 Le paquet

| Element | Valeur |
| --- | --- |
| Run packager | **`47701826266`** (workflow 03, `33f6a32`, conclusion **success**) |
| Pins | `SUDO_STUDIO_REF=4cb5e4a...` ; `BACKEND_RUN_ID=47700504224` ; `RUNTIME_RUN_ID=47700506351` |
| Installer | `SudoStudio-Setup.exe`, **380 987 314 octets**, artefact `16009817326` |
| SHA256 complet installer | **`2ba55f54d56ec5d2f81c43dcc363d62b507e6b93e65231f024541ea1d399c053`** |
| Portable | `SudoStudio-Portable.zip`, **440 335 566 octets** (420,8 Mo), artefact `16010790839` |
| SHA256 complet portable | **`d0f0b7888e29afd5a8cccf31b11fc8c85ac559200c144caf8b06ad1c57756f08`** |
| Smoke-logs | artefact `16011085621` (167 Ko) |

SHA256 = le digest publie par GitHub pour l'artefact telecharge (`SHA256 digest of uploaded artifact zip is ...` dans le journal du run).

Manifeste de build lu dans le journal du paquet :

```
[MANIFEST] Sudo-studio checkout = 4cb5e4a994436bf07d1688d7cbf37dcdef59a51e
[MANIFEST] 15/15 component files present
[MANIFEST] backend: run 47700504224 commit 4cb5e4a... date 2026-12-06T20:54:14Z
[MANIFEST] runtime: run 47700506351 commit 4cb5e4a... date 2026-12-06T20:54:15Z
[MANIFEST] README stamped: Build 5.0.0 commit 4cb5e4a...
[MANIFEST] E1-3: sha complets agent=4cb5e4a backend=4cb5e4a runtime=4cb5e4a built_at=2026-12-06T21:13:23Z
[MANIFEST] PASS: 5.0.0 ss=4cb5e4a backend=run47700504224 runtime=run47700506351 brand=P20-OK
```

Resultat de la fumee (P46 delivery gate, produit **installe** puis lance) :

```
GATE RESULT: SUCCESS (22 checks, 3 skipped)
GATE-PASS P46-1 selftest            SELFTEST: 1 files scanned, 0 require() resolved
GATE-PASS P46-2 agent-handshake     port=49903
GATE-PASS P46-3 editor-exthost-logs 16 logs, 49 lines, 0 registration errors
GATE-PASS P46-4 panels              16/16 panels, exthostErrs=0, pristineDiffs=0
GATE-PASS P46-5 branding            product.json, container views=1, titlebar-svg, titlebar-text, oldlogo-deep, exe-icon
GATE-PASS P46-6 runtime-journal-nctx header OK, n_ctx=4096 requested=4096 (API + journal)
GATE-PASS P46-7 manifest            commit=4cb5e4a files=9 freshness OK
GATE-PASS P46-8a install-pristine   2808 files unchanged
GATE-PASS P46-8b uninstall-no-files exit=0 dir removed ; 0 processes
GATE-PASS P46-9 result-integrity    no secret pattern in result
```

### 2.5 Un echec reel rencontre, et pourquoi il compte

Le premier passage CI de cette etape a **rougi** (run `47698557766`, 3 verifications en echec) : en phase B, 6 fichiers sur 14 etaient refuses en `echec_syntaxe`. Cause exacte, lue dans le journal : sur **Node 18** (version des runners) un fichier `.js` contenant `export` ne passe pas `node --check`, et mon faux fournisseur en produisait. **La verification du produit avait raison** : elle a refuse du code que Node 18 n'accepte pas. Correctif = le faux fournisseur produit du **CommonJS pour `.js`** et du JSX seulement pour `.jsx` (`4cb5e4a`). Les trois workflows sont ensuite passes.

C'est la demonstration que la chaine "le modele ecrit -> le produit verifie -> le fichier est accepte ou refuse" fonctionne, et que la CI attrape la difference entre mon poste et le runner.

---

## 3. PARTIEL (execute, mais incomplet)

### 3.1 `scripts/agent-final.ps1` - non execute

PowerShell est **absent de cet environnement** (`pwsh` introuvable). Le `.ps1` est donc **teste structurellement** (parametres, ecriture sur le Bureau, presence des champs : duree, appels modele, disque, journal, SHA de build lu dans le paquet, RAM libre, ctx effectif, profil) mais **jamais lance**. Voir la commande PC en 4.1.

### 3.2 "Explique ce projet" sans modele

En sandbox, le fournisseur est un **faux** : la phrase part sur le chemin deterministe et rend un resume ("projet de demonstration avec un README et un dossier docs...") avec **0 appel modele**. Avec un vrai modele, la reponse sera redigee par le modele - donc **qualitativement differente**. Ce qui est prouve : la phrase ne casse rien et ne ment pas. Ce qui n'est pas prouve : la qualite de l'explication d'un vrai projet par un vrai modele.

### 3.3 Profil de modele mesure en sandbox

`profil = prudent` ("modele inconnu du catalogue") parce que le modele du faux fournisseur (`faux-e3-3`) n'est pas au catalogue. Le mecanisme est prouve (profil choisi, ctx effectif 4096 mesure par sonde `n_ctx` **et** plafonne par `fenetre_sure`), mais **le profil affiche sur un vrai modele du client n'est pas mesure ici**.

### 3.4 SHA256

Le digest est celui publie par GitHub pour l'artefact ; je ne l'ai **pas recalcule** en local sur les fichiers telecharges.

---

## 4. NON PROUVE - et la commande pour le prouver sur le PC

### 4.1 La recette sur le paquet installe, sur Windows

```
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\agent-final.ps1 `
  -Provider '{"type":"local","baseUrl":"http://127.0.0.1:8080","model":"qwen2.5-coder-7b-instruct"}'
```

Le fichier `SUDO-RECETTE-FINALE-<horodatage>.txt` doit apparaitre sur le Bureau. A verifier dedans : build/SHA (**doit afficher `4cb5e4a...`**), RAM libre, ctx effectif (doit egaler le `n_ctx` du runtime), profil, les 16 phrases de A, B (14 fichiers + jalon), C (1 MCP + 1 skill), D (plantage puis 14/14, refaits=0), et la duree totale.

### 4.2 Le gros prompt de 400 mots avec un **vrai** modele

```
powershell ... -File .\scripts\agent-final.ps1 -Provider '{...}' -CapMs 180000
```

En sandbox, les 14 fichiers sortent d'un faux fournisseur : cela prouve le **mecanisme** (plan, fiche, verification, registre, reprise), pas la **capacite d'un modele reel** a tenir 14 fichiers dans une fenetre de 4096 jetons.

### 4.3 Le MCP distant et le 1,5 B

Inchange depuis E3-2 : MCP **local** d'exemple prouve, MCP **distant** non joignable ici, modele 1,5 B reel non mesure.

---

## 5. Ce que ce prompt ne garantit pas

- **Que l'agent est bon avec un vrai modele.** La recette tourne avec un fournisseur de repetition. Elle prouve la chaine et les garde-fous, pas l'intelligence du modele branche.
- **Que le `.ps1` fonctionne.** Il n'a jamais tourne : ni le chemin `%LOCALAPPDATA%\Programs\Sudo Studio`, ni `SudoStudio.exe` en `ELECTRON_RUN_AS_NODE=1`, ni la lecture de la RAM par `Get-CimInstance` ne sont verifies a l'execution.
- **Que la recette tient sur une machine lente ou occupee.** Les durees (5,3 s) sont mesurees sur un faux fournisseur repondant en millisecondes ; avec un modele local, la phase B peut prendre des minutes. Le plafond `--cap-ms` coupe, il ne rend pas plus rapide.
- **Que les fichiers produits par un vrai modele passent.** Le seul echec de cette etape venait justement de la : du code refuse par la verification de syntaxe. Le produit refuse correctement, mais un modele faible produira des refus en serie.
- **Que le paquet lance sur une autre machine que le runner.** Installateur, portable, panneaux et gate sont prouves sur `windows-latest`; pas sur un Windows 10/11 grand public, ni avec un antivirus, ni derriere un proxy.
- **Que 4096 jetons suffisent a un projet reel.** La fenetre est mesuree et plafonnee ; le decoupage en 14 fiches est ce qui rend la chose tenable, et il n'est pas prouve au-dela de 14 fichiers.
- **Le SHA256 n'est pas recalcule** localement : c'est celui publie par GitHub.
- **Rien sur Linux** (reporte, comme demande) et **rien sur le Mac**.

---

## 6. Etat final

| Element | Valeur |
| --- | --- |
| `main` Sudo-studio | `4cb5e4a994436bf07d1688d7cbf37dcdef59a51e` |
| CI | `00` OK `47699874719` | `01` OK `47700504224` | `02` OK `47700506351` |
| Packager | `33f6a32`, run **`47701826266`** OK |
| Installer | 380 987 314 o, `2ba55f54d56ec5d2f81c43dcc363d62b507e6b93e65231f024541ea1d399c053` |
| Portable | 440 335 566 o, `d0f0b7888e29afd5a8cccf31b11fc8c85ac559200c144caf8b06ad1c57756f08` |
| Fumee | `SUCCESS (22 checks, 3 skipped)`, panneaux 16/16, n_ctx 4096 |
| Tests | 100 suites / 0 failed ; `test-e3-3.js` 23/23 |

### 6.1 Note sur les commits posterieurs au paquet

Le paquet est construit sur `4cb5e4a` (= le code livre). Le commit qui ajoute **ce rapport** ne touche que `docs/` : aucun fichier embarque dans l'installateur ou le portable ne change. C'est la meme regle qu'en E3-1 et E3-2 (le rapport arrive apres le paquet). Consequence assumee : si quelqu'un relance le workflow 03 plus tard, son garde-fou " artefacts construits sur la tete de main " refusera, et il faudra re-pinner sur la tete courante.
