# E3-1 : TRAVAILLER REELLEMENT SUR UN GROS PROMPT

**Date** : 2026-09-24
**Commit** : voir section 9 (branche `main`)
**Prerequis** : socle E2-2 (protocole guide, edition fiable, boucle de verification) - intact.
Le travail reprend l'existant (`spec.js`, `job.js`, `resume.js`, registre d'avancement) sans le reconstruire.

---

## 1. Ce qui a ete livre

| Fichier | Role |
|---|---|
| `sudo-agent/src/cahier.js` | **analyse SANS MODELE** : exigences R1..Rn (listes + phrases), type de projet (Next/API Node/Flutter/FastAPI/statique) avec ses indices, **hors perimetre** (deploiement, CI, materiel, paiement, SMS, cloud) scanne sur TOUT le texte, ambiguites -> question a choix numerotes, conventions |
| `sudo-agent/src/squelette.js` | **5 modeles de projet integres** ecrits par le moteur (0 appel modele) : Next.js, API Node, Flutter, FastAPI, site statique. Jamais d'ecrasement, chemins confines, **installation seulement proposee** (avec raison, jamais lancee) |
| `sudo-agent/src/chantier.js` | le chef d'orchestre : plan ordonne par dependance, **fiche courte par fichier** (role + exigences + signatures des voisins + conventions, <= 60 % de la fenetre), un fichier a la fois, verification apres chaque fichier, **2 essais maximum**, jalon build/tests, **registre sur disque**, reprise "continu", estimation sur vitesses mesurees, **rapport final** |
| routes `POST /chantier`, `POST /chantier/{id}/continuer`, `GET /chantier/{id}` | utilisation reelle depuis le panneau/CLI, avec le fournisseur configure |
| `backend/tests/test-e3-1.js` | le scenario complet (34 controles) |

### Ce que le moteur fait sans aucun modele
L'analyse, le plan, le squelette, l'ordre des fichiers, le rattachement exigence -> fichier,
la verification de syntaxe, le registre, la reprise et le rapport. Le modele ne sert qu'a
**ecrire le contenu d'un fichier a la fois**.

---

## 2. Le cahier utilise (347 mots, application de gestion de stock)

Le texte complet est dans `backend/tests/test-e3-1.js` (constante `CAHIER`) : inventaire de
produits (nom, reference, prix d'achat, prix de vente, quantite), 10 fonctionnalites listees,
4 regles de gestion, 4 exigences d'interface, 4 exigences techniques, 2 exclusions, et deux
demandes finales (deploiement Vercel, SMS).

## 3. ANALYSE (sortie reelle)

```
{analyse}
```

Points a noter : `R1..R23` viennent du texte, **sans modele** ; le deploiement Vercel et les SMS
ne sont pas des puces du cahier, mais le scan du texte les attrape et les classe **hors perimetre**
avec leur raison ("a faire par l'utilisateur"). Un cahier sans techno ne devine rien : il
**pose une question a choix numerotes** (controle 1g).

## 4. PLAN (sortie reelle, valide par LANCER / MODIFIER)

```
{plan}
```

Le plan annonce **14 fichiers / 23 exigences couvertes** et le rapport compare ensuite ce nombre
a ce qui a ete reellement execute. `MODIFIER` rend le plan **sans rien ecrire** (controle 2e).

## 5. SQUELETTE (0 appel modele)

`npm install` n'est **pas** lancee : la commande est proposee avec sa raison et un drapeau
`approuvee: false`. Un fichier existant n'est jamais ecrase (controle 3c), un chemin hors projet
est refuse (3d).

## 6. EXECUTION : un fichier a la fois (sortie reelle)

```
{execution}
```

Ce que montrent ces lignes :
- les fichiers sont ecrits **dans l'ordre du plan**, chacun avec sa **preuve** ("applique (syntaxe : compilateur)") ;
- `lib/mouvements.js` **echoue deux fois** et reste marque `echouee` avec la raison reelle
  (`node --check : ... x.js:3`) : **le travail continue**, il ne s'arrete pas et ne ment pas ;
- `lib/suppression.js` casse **une** fois puis est reecrit au 2e essai (2 essais maximum) ;
- les fiches envoyees au modele ne contiennent **jamais** le cahier (controles 4a-4c) et restent
  sous **60 % de la fenetre reelle** mesuree en jetons.

## 7. PLANTAGE SIMULE PUIS REPRISE "continu" (sortie reelle)

```
{planage}
```

Le chantier s'arrete en plein travail (`statut=arrete`, 9/14 fichiers, 5 restants), le registre
reste sur disque avec ses preuves, puis `reprendre()` relit ce registre et **termine les 5
fichiers restants** (14/14, statut `termine`) sans refaire les 9 deja faits.

## 8. RAPPORT FINAL (sortie reelle, depuis le registre)

```
{rapport}
```

Le rapport ne dit **jamais "termine"** quand un fichier a echoue : ici `STATUT : INCOMPLET`,
avec les exigences R9/R10 en NON FAIT, et les 2 demandes hors perimetre citees separement.
La contre-epreuve (chantier sans echec) donne `STATUT : TERMINE` (controle 8d).

### Estimation du temps (sortie reelle)

```
{estimation}
```

Aucune vitesse mesuree -> **aucune estimation** (le moteur refuse d'inventer). Avec les vitesses
du journal (300 tok/s en lecture, 25 tok/s en generation), 5 fichiers restants = **135 s (2,3 min)**.

## 9. Preuve de bout en bout par HTTP (serveur reel, faux modele local)

```
POST /chantier  {{cahier, projectRoot, valider:"Lancer"}}
  statut : termine | ok : True
  plan   : {{'fichiers': 14, 'exigences': 23}}
  fichiers faits : {{'total': 14, 'faits': 14, 'echoues': 0, 'restants': 0}}
  Verification du projet : fait (Verifie : npm test passe (211 ms, 1 cycle(s)).)

$ find /tmp/proj-e31 -type f | sort
./README.md  ./app/globals.css  ./app/layout.jsx  ./app/page.jsx
./lib/alertes.js  ./lib/calculs.js  ./lib/mouvements.js  ./lib/produits.js
./lib/recherche.js  ./lib/regles.js  ./lib/store.js  ./lib/suppression.js
./package.json  ./test/app.test.js

GET /chantier/demo-e31 -> statut=termine | fichiers=14 | jalons=['fait'] | complet=True
```

Les 14 fichiers sont **reellement dans l'explorateur** (arborescence ci-dessus), pas dans un
message. Le jalon `npm test` a ete lance par le moteur et a passe.

---

## 10. PROUVE / PARTIEL / NON PROUVE

### PROUVE (sorties ci-dessus)
- Analyse sans modele : type, 23 exigences, 2 hors perimetre detectes hors des listes.
- Plan ordonne, nombre annonce = nombre execute, validation `Lancer`/`Modifier`.
- Squelette ecrit sans modele, sans installation, sans ecrasement.
- Un fichier a la fois avec fiche <= 60 % de la fenetre, cahier jamais envoye.
- Verification par fichier, 2 essais maximum, echec marque et travail qui continue.
- Plantage en milieu de chantier + reprise "continu" a la premiere etape non faite.
- Jalon `npm test` execute par le moteur (HTTP).
- Rapport final honnete (FAIT / NON FAIT / hors perimetre), jamais "termine" a tort.
- `run-all` : **98 suites, 0 echec** ; `test-e3-1` : **34/34**.

### PARTIEL
- **Le branchement dans la conversation** (`loop.js`) n'est pas fait : le chantier est expose par
  les routes HTTP et le moteur, pas encore declenche automatiquement par une phrase du panneau.
  Le chemin long-spec existant (P63 `spec.js`/`job.js`) reste celui de la boucle. C'est le
  prochain travail naturel.
- **Le panneau "Changements"** n'affiche pas encore le chantier en direct (les fichiers sont sur
  disque, l'evenement `chantier.fichier` existe mais n'est pas consomme par l'UI).
- **Pause/reprise par bouton** : `enPause()` existe et est teste au niveau module, pas dans l'UI.
- **Le modele reel** n'a pas ete joue ici (aucun runtime LLM dans l'environnement) : les sorties
  ci-dessus viennent d'un fournisseur scripte, puis d'un faux serveur OpenAI local par HTTP.

### NON PROUVE
- La qualite des fichiers produits par un 1,5 B (le mecanisme est prouve, pas le contenu).
- La duree reelle d'un chantier de 14 fichiers sur le PC de l'utilisateur.
- Le comportement sous Windows (chemins, `node --check` sur `.jsx`, `npm test`), non execute ici.

---

## 11. Limites connues (ce qu'un 1,5 B ne produira pas de facon fiable)

1. **Il n'ecrira pas 14 fichiers coherents entre eux.** Le mecanisme tient (registre, fiches,
   verification) ; la coherence fonctionnelle entre modules depend du modele.
2. **Il inventera des signatures** que les voisins n'ont pas : c'est pourquoi la fiche liste les
   signatures deja ecrites, et pourquoi un fichier peut echouer et rester "echouee".
3. **Il ne fera pas de refactorisation transversale.** Un chantier = des fichiers neufs ;
   modifier un fichier existant de 500 lignes reste hors de portee.
4. **Il ecrira du code qui compile mais ne fait pas ce qui est demande.** La verification prouve
   l'existence et la syntaxe, pas le comportement (sauf si un test est present et passe).
5. **Les gros cahiers ne tiennent pas entiers** : le moteur en extrait 23 exigences, mais un
   cahier de 200 exigences depassera ce que le plan peut porter proprement (200 fichiers).
6. **Pas de multimodal**, pas de capture d'ecran, pas de verite terrain : le rapport dit ce qui a
   ete ecrit et verifie, rien de plus.

## 12. Ce que cette etape ne garantit pas

- Aucun gain de qualite mesure sur modele reel (le banc E2-3 sert a le mesurer).
- Aucune garantie que l'application produite fonctionne de bout en bout.
- Aucune garantie de reprise si le disque perd le registre (il est hors projet, mais non replique).
- Aucune garantie sur les commandes d'installation proposees (jamais lancees sans approbation).

---

## 13. Commit, CI et paquet

| Element | Valeur |
|---|---|
| Commit `main` | **`51f941b`** |
| `00 - Test suite` | **succes** (`47679690474`, relance `47679687995`) |
| `01 - Build Backend EXE` | **succes** `47679693099` |
| `02 - Build Runtime` | **succes** `47679695613` |
| Pins packager | `BACKEND_RUN_ID=47679693099`, `RUNTIME_RUN_ID=47679695613`, `SUDO_STUDIO_REF=51f941b...` |
| Paquet | run **`47681279026`** : job `build` **succes** |
| Installateur | `SudoStudio-Installer.zip` - 380 979 335 o, artefact `16001571374`, SHA256 `108e4a549bc30f86fec928e16c5cd63e04c8706be96b3d2e75cebbaeb42c04b6` |
| Portable | `SudoStudio-Portable.zip` - 440 325 081 o, artefact `16001277432`, SHA256 `a812139463e902b37d838c895078f6258a37df4909c1ec8ca32c4ddc1a6a1761` |
| Garde-fous du paquet | `[GATE-PASS]` P46-9 (aucun secret), P46-8a (2807 fichiers intacts apres installation), P46-8b (desinstallation propre) |
| Fumees du paquet | installation Windows + agent e2e : **succes** ; captures : **succes** ; panneaux : **16/16 sur les deux chemins** |

### Incidents du paquet, dits franchement

1. **Job « P35 panel render » rouge** : les 16/16 panneaux passent, mais l'etape
   `start.bat PHASE 5 + hidden launch` echoue avec `no editor window titled Sudo Studio after
   hidden launch`. Reproduit **deux fois** sur ce paquet, alors qu'il passait sur le paquet
   precedent (`f69bd0c`). Aucun code de E2-3/E3-1 ne touche l'editeur, `start.bat` ni
   `launch_hidden.vbs` : **cause non identifiee**, a traiter en E3-2 avant de considerer ce
   paquet comme une version de reference.
2. Le job `build` (l'installateur et le portable) est vert, et la fumee d'installation +
   agent e2e est verte : **le produit s'installe et l'agent fonctionne** ; c'est le demarrage
   *cache* de l'editeur qui n'a pas ete observe dans le runner.
