# P72 - Rapport d'avancement (apres la Partie 0)

Date : 24 septembre 2026. Branche : `main`. Depot : `juleszackaria-lab/sudo-studio`.

> **Point bloquant, dit tout de suite** : l'environnement de travail a ete
> reinitialise et **les identifiants git n'y sont plus** (le depot a ete
> restaure par un clone public de `main`, tete `7b95d8e`). Tout le travail
> ci-dessous est **commite localement** (`538e54d`, `771987f`) et **vert en
> local**, mais **rien n'a pu etre pousse** : ni run CI, ni paquet
> `sudo-studio-packager`, ni banc sur le paquet installe. Les lignes
> « PROUVE EN CI » et « paquet » sont donc marquees **NON FAIT** plus bas, sans
> aucune substitution de preuve.

## 1. Ce qui a change dans le code (et pourquoi)

| Fichier | Changement | Pourquoi |
| --- | --- | --- |
| `sudo-agent/src/p70/ops.js` | la corbeille est `…\agent\trash\<session>\<id>` (`trashRoot()`, surchargeable par `SUDO_AGENT_TRASH`) | P72-C2 : la suppression doit etre **restaurable** dans la corbeille du produit, pas dans un dossier de travail ad hoc |
| `sudo-agent/src/p70/fast.js` | le point de retour est memorise aussi quand la suppression est **directe** (avant : seul le chemin « approbation puis oui » le faisait) | **bug reel trouve par T3** : « annule le run » ne pouvait rien restaurer apres une suppression directe |
| `sudo-agent/src/p70/intent.js` | `cree X contenu: …` : le contenu n'est plus pris pour la cible | **bug reel trouve par T10** : `cree notes.txt contenu: bonjour` creait un fichier nomme `bonjour` |
| `sudo-agent/src/p70/timing.js` + `loop.js` | nouvelle ligne de journal `chemin rapide \| intention=… \| appelsModele=…` | exigence P72 : prouver le chemin rapide par une ligne, pas par une affirmation |
| `sudo-agent/src/loop.js` | **C13** : `skill`/`skill_load` retires si 0 skill actif, `mcp_call` si 0 MCP ; **C14** : le plafond de capacite ne retire plus un outil choisi par le routeur ; **A6** : journal `outils exposes au modele` (noms + raison de chaque outil) | P72-A : la surface reellement envoyee doit etre lisible par tour |
| `sudo-agent/src/prereq.js` | `envSnapshot()` passe par `p70/env.resolveTools` (`source: 'unifie'`), repli sur l'ancienne sonde | P72-E : **une seule** source de detection d'environnement |
| `sudo-agent/src/msgFr.js` (nouveau) | table codes -> francais + `describeEvent()` ; un code inconnu n'affiche **jamais** le code | P72-D19 : aucun code interne a l'ecran |
| `sudo-agent/src/server.js` | chaque evenement emis passe par `msgFr.describeEvent()` | idem |
| `sudo-ai-extension/src/agent/AgentPanel.js` | `renderDone` affiche `statusText` / `reasonText` | idem (plus de `await_choice` brut) |
| `backend/tests/test-p72-acceptance.js` (nouveau) | 44 controles T1..T12 + codes FR, avec controles negatifs | preuve locale |
| `backend/tests/test-p72-surface.js` (nouveau) | 18 controles de surface avec **faux fournisseur** | preuve « moteur seul » |
| `scripts/agent-p72.ps1` (nouveau) | banc T1..T12 sur le **paquet installe** | livrable |
| `docs/P72-CODES-FR.md` (nouveau) | table codes -> francais | livrable |

Deux tests existants ont ete **mis a jour pour dire la nouvelle regle**, pas
affaiblis :

- `backend/tests/test-p54-agent-extensions.js` D4 affirmait « outil skill
  toujours propose ». La regle P72 dit l'inverse (skill seulement s'il est
  actif). L'assertion a ete retournee, et le **controle positif** (skill actif
  -> skill expose) existe dans `test-p72-surface.js`.
- `backend/tests/test-p26-agent-loop.js` E1 comptait 13 outils dont `skill` ;
  c'est 12, sans `skill` ni `skill_load`, avec la meme reference au controle
  positif.

Aucun test n'a ete desactive, aucun `#TODO` ajoute, aucune protection retiree.

## 2. Ce qui est PROUVE (local, code de `main`)

Environnement : Linux (sandbox), Node 20.20. Temps mesures sur systeme de
fichiers temporaire — ce ne sont **pas** des mesures Windows, elles sont
donnees telles quelles.

| Point | Resultat | Preuve |
| --- | --- | --- |
| **T1** supprimer un fichier | PASS | fichier absent du disque, **0 appel modele**, 1–6 ms (limite 5 s), ligne `chemin rapide \| intention=delete \| appelsModele=0` ecrite au journal |
| **T2** supprimer un dossier (`.github`, 2 fichiers) | PASS | « … et ses 2 fichier(s) ne sont plus sur le disque (verifie) », dossier absent, 2–5 ms (limite 10 s) |
| **T3** `annule le run` | PASS | arborescence restauree **a l'identique** (comparaison fichier par fichier + taille), payload present dans la corbeille |
| **T4** `.github` n'est pas `.git` | PASS | `.github` part ; `.git` intact et confirmation explicite exigee |
| **T5** nom ambigu (`route.ts` : 2 candidats) | PASS | **rien** supprime, une question en francais, aucun code interne |
| **T6** nouveau message apres un tour PARTIEL | PASS (deja en place) | `test-p52-agent-pause.js` **P7** : « nouvelle ACTION pendant le choix : abandon implicite + nouvelle demande » ; P5/P8 (question Reprendre/Abandonner) restent verts. Mon premier correctif supprimait cette question : il a ete **annule** (c'etait une regression) |
| **T8** surface d'outils honnete | PASS (moteur seul) | `test-p72-surface.js` : 0 skill actif -> ni `skill` ni `skill_load` ; 0 MCP -> pas de `mcp_call` ; **controle negatif** : skill actif -> `skill` revient |
| **T9** une seule source d'environnement | PASS | sonde et `p70/env` enumerent **exactement** les memes binaires ; `source=unifie` ; **controle negatif** : `present` (sonde) == `paths` (p70) |
| **T10** lire / lister / creer / renommer | PASS | 4 operations par le chemin rapide, contenu et arborescence verifies (bug de cible corrige) |
| **T11** consigne composee | PASS | 2 sous-taches executees, **0 appel modele**, 1 resultat par sous-tache ; une sous-tache qui releve du moteur est **signalee**, pas perdue |
| **D19** codes internes en francais | PASS | 25 codes couverts ; aucun code ne fuit dans la phrase ; **controle negatif** : table amputee d'une entree -> le controle de couverture **rougit** ; panneau verifie |
| **A6** journal des outils exposes | PASS | chaque tour ecrit `outils exposes au modele` avec `count`, `noms`, `raisons` |

Suites de regression locales : **79 suites, 3 en echec**, et ces 3 echecs sont
**d'environnement** (`Cannot find module 'express' / 'socket.io' / 'helmet'` :
les `node_modules` du backend ne sont pas installes dans cette sandbox ; le
serveur backend ne demarre donc pas). P26 28/28, P52 19/19, P54 23/23, P63
49/49, P70 33/33 + 15 + 40 + 17, P71 25 + 21 + 10, P72 44 + 18 : tous verts.

## 3. PROUVE EN CI (moteur seul)

Rien de nouveau : **aucun run n'a pu etre lance** (pas d'identifiants git).
Le dernier etat CI connu reste le run **`46162002237`** (`success`, 14/14 jobs)
sur le commit `f146e4a`, avant les changements P72 de cette session.

## 4. PARTIEL

| Point | Etat |
| --- | --- |
| **C14** le plafond ne retire jamais un outil route | code ecrit + journal `outils routes preserves malgre le plafond`, mais **aucun test ne declenche** ce chemin (il faut un tour avec routeur + profil qui plafonne). Non prouve. |
| **T8 / garde MCP** | la garde `mcp_call` est une **seconde barriere** : le constructeur de schemas ne propose jamais `mcp_call` sans serveur MCP. Le resultat visible est prouve, la garde elle-meme ne se declenche pas. |
| **`scripts/agent-p72.ps1`** | ecrit, **jamais execute** : aucun PowerShell dans cet environnement. Non prouve. |

## 5. NON FAIT (et pourquoi ca ne peut pas etre maquille)

| Livrable | Etat |
| --- | --- |
| **T7** audit par le moteur <= 30 s, <= 1 appel modele, 0 `skill` | **NON FAIT** — pas de mesure |
| **T12** question simple sans outil | **NON FAIT** — exige le vrai modele Qwen2.5-Coder-1.5B Q4_K_M |
| **Paquet officiel re-buildе sur la tete de `main`** (URL, taille, SHA256 complet, SHA lu dans l'installe) | **NON FAIT** — exige `sudo-studio-packager` via CI |
| **Banc T1..T12 sur le paquet installe** (`scripts/agent-p72.ps1`) | **NON FAIT** — meme cause |
| **`03-package.yml` : branchement du banc** | **NON FAIT** — sans run, un branchement non verifie ne vaut pas une preuve |

## 6. Ce que ce prompt ne garantit pas

- Il ne garantit **pas** que le paquet installe se comporte comme le code de
  `main` : aucune mesure sur l'installeur n'a ete faite ici.
- Il ne garantit **pas** les temps sur Windows : les chiffres ci-dessus viennent
  d'un systeme de fichiers temporaire Linux.
- Il ne garantit **pas** le comportement avec le vrai modele (T7, T12) : tout ce
  qui est « moteur seul » est etiquete comme tel.
- Il ne garantit **pas** que la suppression recursive suive les liens
  symboliques : le code ne les suit pas, mais ce n'est verifie par aucun test
  dedie dans cette session.
- Il ne garantit **pas** C14 (plafond / outil route) au-dela de la lecture du
  code.
