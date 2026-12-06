# E3-2 - MCP LOCAUX ET DISTANTS, SKILLS : RAPPORT HONNETE

Date : 2026-09-24. Branche : `main`. Aucun nouveau workflow, aucune suite
lourde ajoutee (`test-e3-2` = 7 s en local). ASCII only.

## 1. Ce que demandait l'etape

1. client MCP stdio (hors ligne) et HTTP distant, distant seulement avec
   Internet ET sans mode etanche, message clair sinon ; outils listes au
   branchement ; compteur "N MCP actifs" fiable ;
2. permissions par serveur (une fois / session / projet / jamais), serveur +
   outil + arguments affiches AVANT execution ; outils MCP enregistres
   dynamiquement dans le registre des capacites ;
3. appel par le PETIT modele sans JSON : serveurs numerotes, puis outils
   numerotes, puis arguments champ par champ d'apres le schema ; le profil
   grand garde les appels d'outils natifs ;
4. skills a la demande : nom + une ligne seulement dans le contexte, corps
   complet charge pour la tache ou le skill est choisi, jamais plus de 25 % de
   la fenetre ;
5. a 4096 de contexte, extensions presentes en version compacte ; si elles sont
   omises, l'interface dit pourquoi ;
6. robustesse : delais, erreurs en francais, reconnexion, journal par serveur ;
   un MCP en panne ne bloque jamais l'agent ;
7. exemples livres : un serveur MCP stdio et un skill, utilisables.

## 2. Ce qui existait deja, ce qui manquait

Existait (E1/P26/P50/P57/P67) : transport stdio, transport http, liste
d'outils, permissions generiques, page Agent Extensions, inventaire, surface
compacte a 4096, outil `mcp_call` pour les modeles a outils natifs.

Manquait, et c'est ce que cette etape ajoute :

- le MCP distant ne verifiait NI le mode etanche NI la presence d'Internet
  avant de se brancher : il echouait par un timeout generique ;
- aucune permission PAR SERVEUR persistante (seulement des regles par appel) ;
- aucun chemin numerote pour le petit modele : rien entre "l'outil existe" et
  "le petit modele doit ecrire du JSON" ;
- les outils MCP n'entraient pas dans "que sais-tu faire ?" ;
- les skills n'avaient ni choix par correspondance ni plafond a 25 % de la
  fenetre (8000 caracteres fixes) ;
- l'omission d'extensions a 4096 disait "aucune extension dans le projet"
  meme quand il y en avait, et l'interface ne disait rien ;
- aucun exemple utilisable.

## 3. Fichiers

| Fichier | Role |
|---|---|
| `sudo-agent/src/extensionsGuide.js` (nouveau, 430 l.) | parcours numerote : serveurs -> outils -> champs -> recapitulatif -> autorisation -> execution ; etat sur disque ; permissions par serveur ; delai et panne non bloquants |
| `sudo-agent/src/mcp.js` | `remotePreflight` (mode etanche + Internet), `setNetProbe`/`setSealedProbe`, `savePolicy`/`allowServer`, `delai` du serveur applique aussi a `initialize` et `tools/list`, `listTools` enregistre les outils reels (`expose`) |
| `sudo-agent/src/skills.js` | `matchSkill` (choix par le moteur, jamais si l'utilisateur nomme le skill), `budgetSkill` (25 % de la fenetre), `loadSkillPourTache` |
| `sudo-agent/src/capabilityRegistry.js` | section "Extensions actives" dans la reponse a "que sais-tu faire ?" (outils MCP dynamiques + skills) |
| `sudo-agent/src/extensions.js` | `summary().raison` : a zero, l'interface dit pourquoi |
| `sudo-agent/src/loop.js` | tour "extension" AVANT le modele (0 appel modele) pour le profil petit ; skill choisi par le moteur injecte dans le budget ; journal d'omission corrige |
| `sudo-ai-extension/src/agent/AgentPanel.js` | l'infobulle de l'en-tete reprend la raison quand le compteur est a zero |
| `exemples/mcp-documents/server.js` (nouveau) | serveur MCP stdio d'exemple : `chercher_documents`, `lister_documents` |
| `exemples/skills/revue-cahier/SKILL.md` (nouveau) | skill d'exemple (revue de cahier des charges) |
| `exemples/installer.js` (nouveau) | installe l'exemple (mcp.json + liste d'autorisation + skill actif) |
| `scripts/agent-e3-2-distant.js` (nouveau) | verification du MCP distant SUR LE PC (Internet + jeton) |
| `backend/tests/test-e3-2.js` (nouveau, 49 controles) | tout ce qui suit, execute pour de vrai |

## 4. PROUVE (sorties collees)

### 4.1 Exemples installes, compteur d'en-tete

```
ok - exemples : installer.js se termine sans erreur
ok - exemples : serveur MCP "documents" ecrit dans mcp.json
ok - exemples : skill "revue-cahier" installe et actif
     compteur : 1 MCP, 1 skill actif
ok - en-tete : "1 MCP, 1 skill actif"
ok - registre : "que sais-tu faire ?" cite le serveur MCP actif
ok - registre : "que sais-tu faire ?" cite le skill actif
ok - registre : les outils MCP apparaissent apres branchement
```

### 4.1 bis Le panneau lit ces deux routes (serveur reel, requete HTTP)

```
$ curl -H "Authorization: Bearer ..." http://127.0.0.1:7413/extensions/summary
{"mcp":1,"mcpEnabled":1,"skills":1,"skillsActive":1,"commands":0,"agents":0,
 "label":"1 MCP, 1 skill actif","raison":"", ...}

$ curl -H "Authorization: Bearer ..." http://127.0.0.1:7413/extensions/registry
{"mcp":[{"kind":"mcp","name":"documents","description":"Recherche dans les documents
du projet (exemple E3-2)","enabled":true,"transport":"stdio", ...}],
 "skills":[{"kind":"skill","name":"revue-cahier","scope":"global",
 "description":"Relit un cahier des charges et rend la liste des exigences ..."}]}
```

Et la meme route quand il n'y a rien (l'interface a de quoi dire POURQUOI) :

```
{"mcp":0,"mcpEnabled":0,"skills":0,"skillsActive":0,"label":"0 MCP, 0 skill actif",
 "raison":"aucune extension configuree pour ce projet"}
```

### 4.2 Skill a la demande (nom + une ligne, corps borne)

```
ok - skill : le contexte ne contient que le nom + une ligne
ok - skill : le moteur choisit revue-cahier par correspondance
ok - skill : aucune correspondance -> aucun skill charge
     4096 jetons -> budget skill 4096 caracteres (25 % = 4096), texte 4112
ok - skill : budget = 25 % de la fenetre (4096 -> 4096)
ok - skill : texte borne au budget et marque tronque
```

### 4.3 MCP stdio reel (processus fils) et parcours numerote

```
     outils du serveur : chercher_documents, lister_documents
ok - MCP local : branchement stdio + tools/list reel
ok - MCP local : appel reel -> lignes du projet
--- proposition ---
Extensions MCP disponibles :
1. MCP documents (local) - outils connus : chercher_documents, lister_documents - Recherche dans les documents du projet (exemple E3-2)

Reponds par le numero du serveur a utiliser (ou 0 pour annuler).
--- outils ---
Outils de MCP documents :
1. chercher_documents - Cherche une phrase dans les documents du projet et rend fichier:ligne.
2. lister_documents - Liste les documents texte du projet (markdown, txt).
--- champ 1 ---
Champ 1/2 : requete (string, obligatoire).
Texte a chercher (accents ignores).
--- recapitulatif ---
Serveur : documents
Outil : chercher_documents
Arguments : requete=stock, limite=3

Autoriser cet appel ?
1. une fois
2. cette session
3. ce projet
4. jamais
--- resultat ---
Resultat de MCP documents/chercher_documents (1 ms) :
3 resultat(s) pour "stock" :
docs/regles.txt:2: Regle 2 : le stock ne devient jamais negatif.
docs/stock.md:1: # Gestion de stock
docs/stock.md:3: Le stock est mis a jour apres chaque vente.
ok - journal : serveur, outil, arguments et duree traces
ok - audit : l appel est ecrit sur disque (serveur/outil/code)
```

### 4.4 Le VRAI agent (loop.js) : 0 appel modele, resultat dans le panneau

```
ok - agent : la demande ouvre le guide numerote (0 appel modele)
ok - agent : "1" liste les outils sans modele
ok - agent : "1" demande le premier champ
ok - agent : la valeur remplit le champ et passe au suivant
ok - agent : "-" garde la valeur par defaut puis demande l autorisation
--- reponse finale de l agent ---
Resultat de MCP documents/chercher_documents (1 ms) :
4 resultat(s) pour "stock" :
docs/regles.txt:2: Regle 2 : le stock ne devient jamais negatif.
docs/stock.md:1: # Gestion de stock
docs/stock.md:3: Le stock est mis a jour apres chaque vente.
docs/stock.md:4: Une vente superieure au stock est refusee.
ok - agent : le fournisseur n a JAMAIS ete appele
ok - panneau : le resultat est le dernier message de la conversation
ok - panneau : le tour porte l extension utilisee (serveur, outil, duree)
ok - journal agent : l appel reel y est ecrit
```

Le fournisseur du test leve une exception s'il est appele : il ne l'a jamais
ete. Tout le tour est fait par le moteur.

### 4.5 Permissions

```
ok - permissions : portee "ce projet" -> execution sans redemander
ok - permissions : "jamais" -> refus dit en francais
ok - permissions : "jamais" est persistant
ok - permissions : un serveur refuse n est plus propose a l execution
```

`mcp_autorisations.json` (portee par serveur) et `mcp_refus.json` survivent au
redemarrage.

### 4.6 MCP distant : refus clairs (mode etanche, hors ligne)

```
     etanche : serveur MCP distant refuse : le mode etanche est actif. Desactivez-le (Administration > Politiques) pour utiliser distant.
ok - distant : mode etanche -> refus clair, aucune connexion
ok - distant : le branchement echoue avec le meme message francais
     hors ligne : serveur MCP distant injoignable : aucune connexion Internet detectee. distant reste configure ; les serveurs MCP locaux, eux, fonctionnent hors ligne.
ok - distant : sans Internet -> refus clair (et les locaux continuent)
ok - distant : Internet + mode normal -> le garde laisse passer
ok - distant : l echec reseau est rendu sans bloquer (erreur, pas de crash)
```

### 4.7 Robustesse

```
ok - panne : un serveur qui meurt ne bloque pas (erreur remontee)
     panne : Le serveur MCP casse n a pas repondu (client MCP ferme). Le travail continue sans lui ; verifiez Agent Extensions > MCP.
ok - panne : message francais, le travail continue (pas d exception)
ok - panne : un serveur muet rend la main (delai depasse, pas de blocage)
ok - reconnexion : le serveur sain redemarre et repond
ok - reconnexion : un appel reel repasse apres les pannes
```

### 4.8 Contexte 4096

```
ok - 4096 : surface compacte (MCP et skill nommes, descriptions tronquees)
ok - 4096 : sans extension, le journal dit pourquoi (raison explicite)
journal : extensions omises : aucune extension active (0 MCP, 0 skill) | ctx=4096 min=8192 mcp=0 skills=0 raison=aucune extension configuree pour ce projet
```

### 4.9 Non-regression

```
TOTAL: 99 suites, 0 failed
```

(98 suites d'avant + `test-e3-2`. P54 et P65, qui verifient les anciens
contrats d'extensions, passent : le guide numerote est reserve au profil petit
et ne prend jamais le tour d'un modele a outils natifs.)

## 5. PARTIEL

- **"Journal par serveur"** : les appels sont traces avec le nom du serveur
  dans `audit.jsonl` et dans le journal de l'agent, mais il n'y a pas un
  fichier de journal distinct par serveur. Filtrable, pas separe.
- **Panne d'un serveur pendant un guide** : l'agent continue, mais l'outil
  n'est pas reessaye automatiquement dans le meme tour (l'utilisateur relance).
- **Descriptions d'outils dans la proposition** : avant le premier
  branchement, seuls les NOMS d'outils sont connus (les descriptions arrivent
  avec `tools/list`). La proposition les affiche des le premier appel.
- **Compteur d'en-tete** : il compte les serveurs ACTIFS configures, pas les
  serveurs joignables a cet instant (un serveur en panne reste compte actif,
  et le titre de l'infobulle le precise).

## 6. NON PROUVE

- **MCP distant reellement joignable** : aucun serveur MCP http(s) public n'a
  ete appele ici (pas de jeton, pas d'endpoint). Ce qui est prouve, c'est le
  refus argumente (etanche, hors ligne) et le fait qu'un echec reseau ne bloque
  pas l'agent. Pour la preuve complete sur le PC :
  `scripts/agent-e3-2-distant.js` (voir `scripts/E3-2-MCP-DISTANT.md`).
- **Petit modele reel (1,5 B)** : le parcours numerote est prouve avec un
  fournisseur scripte qui n'est jamais appele. Qu'un 1,5 B choisisse toujours
  le bon numero n'est pas prouve.
- **Windows / paquet** : la suite tourne sous Linux ; le comportement du
  paquet Windows est couvert par le job 03 (build + fumee), pas par ce test.
- **Page Agent Extensions en conditions reelles** : l'infobulle est modifiee
  au niveau source ; elle n'a pas ete capturee dans l'editeur.

## 7. Limites connues (ce qu'un 1,5 B ne fera pas de facon fiable)

- remplir un champ quand le schema demande du JSON imbrique (le guide refuse
  proprement au-dela d'un objet simple) ;
- choisir seul le bon outil sur un serveur qui en expose vingt : les numeros
  l'aident, mais le moteur ne note que les noms et descriptions ;
- enchainer deux outils MCP dans un seul tour sans intervention ;
- respecter un skill long : le budget de 25 % le tronque, et un petit modele
  oublie souvent la fin d'une procedure tronquee.

## 8. Script pour le PC (MCP distant)

`scripts/E3-2-MCP-DISTANT.md` decrit les trois executions a faire a la main
(mode etanche attendu en refus, hors ligne attendu en refus, mode normal avec
jeton attendu en succes). Le script sort en code 0 seulement si le resultat
observe est celui attendu.

## 9. Commit sur `main`, CI et paquet

| Element | Valeur |
|---|---|
| Commit `main` | **`9895cf6`** (`587d38e..9895cf6`) |
| `00 - Test suite` | **succes** `47691590524` (et `47691589078`) |
| `01 - Build Backend EXE` | **succes** `47691592419` |
| `02 - Build Runtime` | **succes** `47691594249` |
| Pins packager | `SUDO_STUDIO_REF=9895cf6`, backend `47691592419`, runtime `47691594249` (commit packager `a11f5dc`) |
| Paquet | run **`47692827655` : succes complet**, tous les jobs verts |
| Installateur | `SudoStudio-Installer.zip` - 380 979 095 o, artefact `16005994447`, SHA256 `0e3c738b8bc77ff1aa8a55f14a0d749fbfbef147e5d418ff957b119e85839cc7` |
| Portable | `SudoStudio-Portable.zip` - 440 341 240 o, artefact `16006905785`, SHA256 `dc20621585dc8d6a02ba82222bd67a198e9329ec7e052a9c62cc8bc2b0e05728` |
| Fumees du paquet | installation Windows + agent e2e **succes**, captures **succes**, **panneaux 16/16 sur les deux chemins** |
| CI ajoutee | aucune : `test-e3-2.js` s'execute dans la suite existante, 7 s en local |

**Incident E3-1 clos (a moitie)** : le job P35 etait rouge sur le paquet
precedent (`start.bat PHASE 5`, aucune fenetre apres lancement cache). Il est
**vert sur ce paquet**, sans changement de code de notre cote sur `start.bat`
ni sur l'editeur. Conclusion honnete : echec intermittent du lancement cache
dans le runner, non explique, non reproduit ici. A surveiller sur le prochain
paquet ; si cela revient, la trace a garder est `panel-render` + `startup.log`.
