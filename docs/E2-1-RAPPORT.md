# E2-1 - MODE AGENT, ETAPE 2 (1/3) : PROFILS DE MODELE, MATERIEL, FOURNISSEUR DU CLIENT

Date : 2026-12-06. Base : `main` (reconstruite, voir "Limites connues").

## 1. Ce qui est livre

| element | fichier | nature |
|---|---|---|
| Detection du materiel | `sudo-agent/src/hardware.js` | RAM totale/libre, coeurs, AVX2, GPU (nvidia-smi puis registre), CPU, OS |
| Profils de modele | `sudo-agent/data/model-profiles.json` | **DONNEES** : 5 profils + regles de selection + protocoles |
| Chargeur / choix | `sudo-agent/src/modelProfiles.js` | choix auto, surcharge admin, recommandation catalogue |
| Fournisseur du client | `sudo-agent/src/providerProbe.js` | test de connexion, sonde de capacite, choix du protocole |
| Mode etanche | `sudo-agent/src/utils/netGuard.js` | hote interne autorise **seulement** sur decision explicite |
| Journal | `sudo-agent/src/journal.js` + `server.js` | 3 lignes d'en-tete : materiel, profil+raison, modele recommande |
| Panneau agent | `sudo-ai-extension/src/agent/AgentPanel.js` + `AgentEngine.js` | badge "Profil : <id> (<fenetre>)" + infobulle (raison + materiel) |
| Endpoints | `GET /materiel`, `POST /provider/probe` (agent) | lecture seule / acte explicite |
| Suite | `backend/tests/test-e2-1.js` | **37 checks**, enregistree dans `run-all.js` |

## 2. Sorties reelles (collees)

### 2.1 Detection du materiel, sur la machine d'execution

```
MATERIEL DETECTE : {"ramTotalGb":1.9,"ramFreeGb":1.2,"ramFreeSource":"/proc/meminfo MemAvailable",
 "cores":2,"avx2":true,"gpu":null,"cpu":"Intel(R) Xeon(R) Processor @ 2.60GHz",
 "os":"linux 6.1.189+ x64","detectedAt":"2026-12-06T15:13:27.027Z"}
LIGNE AFFICHEE   : Materiel : 1.9 Go (1.2 Go libres), 2 coeurs, pas de GPU, AVX2 oui
```

AVX2 vaut `true`/`false`/`null` : sous Windows PowerShell 5.1 ne l'expose pas, le
produit ecrit **"non mesure"**, il ne devine pas.

### 2.2 Trois situations simulees

```
profil 1 : Profil modele : petit (modele 3 B (<= 4 B) et RAM libre 3.2 Go (<= 6 Go)) | protocole=texte_guide | fenetre_sure=4096 | outils_max=8 | budget_prompt=20%
profil 2 : Profil modele : standard (aucune regle particuliere (profil par defaut)) | protocole=auto | fenetre_sure=8192 | outils_max=12 | budget_prompt=25%
profil 3 : Profil modele : externe (fournisseur externe) | protocole=outils_natifs | fenetre_sure=32768 | outils_max=32 | budget_prompt=30%
```

Modele inconnu (`mon-modele-maison`) -> `prudent` + avertissement visible :
"Modele inconnu du catalogue : profil prudent applique (fenetre 4096, 6 outils, texte guide)."
Surcharge administrateur (`override: grand`) -> `grand`, `source=administrateur`, raison dite.

### 2.3 Sonde du fournisseur (faux serveur OpenAI local)

```
AVEC appels d'outils natifs :
  ok=True protocole=outils_natifs
  raison= sonde : tool_calls=[sudo_ping] finish_reason=tool_calls -> appels d outils natifs
  contexte= 32768   vitesse= mesuree en tokens/s

SANS appels natifs (le modele repond en texte) :
  outilsNatifs=false preuve="200 sans tool_calls (finish_reason=stop)" -> protocole=texte_guide

SERVEUR QUI REFUSE LE CHAMP tools (HTTP 400) :
  outilsNatifs=false preuve="HTTP 400 : le serveur refuse le champ tools" -> texte_guide
```

### 2.4 Lignes de journal (ecrites au demarrage, lues dans agent.log)

```
# materiel: Materiel : 1.9 Go (1.2 Go libres), 2 coeurs, pas de GPU, AVX2 oui
# profil modele: Profil modele : standard (aucune regle particuliere (profil par defaut)) | protocole=auto | fenetre_sure=8192 | outils_max=12 | budget_prompt=25%
# modele recommande: Qwen2.5 Coder 1.5B Q4_K_M : tient sur ce poste (... NON MESUREE : plancher theorique = taille du fichier)
```

### 2.5 Suite E2-1

```
E2-1 : 37 checks passed, 0 failed
```

dont : cle jamais renvoyee, fournisseur jamais actif par defaut, mode etanche
(hote interne refuse sans autorisation, autorise avec `allow_internal` ou liste
nominative, adresse publique toujours refusee), recommandation qui dit
"NON MESUREE" au lieu d'inventer une RAM.

## 3. PARTIEL / NON PROUVE

- **Poussee sur main : NON FAITE.** Le jeton a ete retire des remotes apres la
  derniere session (consigne "aucun jeton dans le depot") ; sans lui, `git push`
  est refuse. Commit local pret.
- **"Runtime & Models" (panneau Runtime)** : ligne non cablee. Les valeurs sont
  disponibles (`GET /materiel`, badge du panneau agent), mais le panneau Runtime
  ne les affiche pas encore.
- **GPU NVIDIA / registre Windows / AVX2 Windows** : code ecrit, **non execute**
  (machine de test Linux sans GPU). PARTIEL.
- **Fournisseur du client reel** (serveur interne du client) : sonde prouvee
  contre un faux serveur OpenAI (avec et sans outils natifs), pas contre un vrai.
- **Trousseau** : `POST /provider/probe` accepte `apiKeyRef` et lit le trousseau ;
  le chemin complet (cle deposee par l'interface) n'est pas teste ici.
- **Package / CI** : non relances (pas de push, pas de jeton packager).

## 4. Limites connues

- La base de travail a du etre **reconstruite** : l'arbre de travail a perdu des
  fichiers entre deux sessions (`.git`, `.github`, `sudo-agent/src/*.js`, ~93
  suites). Reconstruction depuis `E1-3.bundle` (commit `005836a`) + les
  correctifs de la session precedente re-appliques (annulation du dernier tour,
  mots du registre, messages lisibles, consigne affichee, repli `reasonText`).
  Consequence : `test-p59-platform` reste a **49/53** sur cette base
  (C2/C3 : "route intention = doctor"), **avant** tout travail E2-1.
- `ram_min_mb` du catalogue vaut `null` pour les 12 modeles : la recommandation
  affiche donc "NON MESUREE : plancher theorique = taille du fichier". Aucune
  promesse de performance.
- Le profil "externe" fixe `ram_conseillee_go: 0` : le materiel local ne porte
  pas le modele, la sonde decide des appels natifs.
- Un manifeste de profils absente degrade le profil (`indisponible`) mais
  **n'empeche plus** l'ecriture de l'en-tete du journal (defaut trouve par
  `test-e1-3` 5a pendant ce travail, corrige et verifie).

## 5. Ce que cette etape ne garantit pas

- Aucune mesure de qualite ou de vitesse d'un vrai modele : la sonde mesure ce
  que le serveur veut bien dire, et note `null` sinon.
- Aucune garantie que le GPU soit exploite : la detection GPU ne change pas
  encore le choix du runtime (les couches GPU viendront dans les etapes 2/3).
- Le profil ne remplace pas la validation utilisateur : il fixe fenetre, outils
  et budget, pas la justesse des reponses.
