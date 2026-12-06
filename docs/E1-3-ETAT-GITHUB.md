# E1-3 - Etat reel de GitHub, et pourquoi je ne peux ni pousser ni lancer le paquet

Mesure du 2026-09-24, faite avec l API publique de GitHub (lecture seule) et
avec de vraies tentatives d ecriture. Tout ce qui suit est **constate**, pas
suppose.

---

## 1. Les deux tentatives, avec leurs sorties exactes

### 1.1 Push

```
$ git remote add origin https://github.com/juleszackaria-lab/Sudo-studio.git
$ git push origin main
fatal: could not read Username for 'https://github.com': terminal prompts disabled
```

Aucun moyen de s authentifier sur cette machine :

```
$ git remote -v            -> (vide, avant l ajout ci-dessus)
$ which gh                 -> gh absent
$ ls ~/.ssh                -> (aucun dossier)
$ ls ~/.git-credentials    -> absent
$ env | grep -i token      -> (aucune variable GH_TOKEN / GITHUB_TOKEN / PAT)
$ list_connector_tools("github") -> unsupported
```

### 1.2 Lancement du paquet (dispatch du workflow)

```
$ curl -X POST .../sudo-studio-packager/actions/workflows/03-package.yml/dispatches
HTTP 401
{"message":"Requires authentication", ...}
```

### 1.3 Telechargement de l installateur deja construit

```
$ curl -L .../actions/artifacts/15663035351/zip
HTTP 401  {"message":"Requires authentication", ...}
```

(Les artefacts Actions exigent un jeton **meme sur un depot public**. Il n y a
pas non plus de Release : `GET /releases` renvoie `[]`.)

### 1.4 Outils de build Windows

```
wine: absent | iscc: absent | makensis: absent | mono: absent | dotnet: absent
```

Autrement dit : meme avec le code, **aucun installateur Windows ne peut etre
compile sur cette machine**.

---

## 2. Ce que GitHub contient vraiment aujourd hui

| Element | Valeur reelle |
|---|---|
| `Sudo-studio` `main` | **`a83f225c2e1f40bac9ae7ea48e887a3edeaad052`** = commit **E1-1** |
| E1-2 / E1-3 sur GitHub | **NON** (mes commits sont locaux : `97b6704`, `dcc715a`) |
| Dernier `00-test-suite` (a83f225) | run [47584032988](https://github.com/juleszackaria-lab/Sudo-studio/actions/runs/47584032988) - **success - 275 s** |
| Dernier `01-backend-build` | run [46945584684](https://github.com/juleszackaria-lab/Sudo-studio/actions/runs/46945584684) - success - **77 s** (commit 2045a52) |
| Dernier `02-runtime-build` | run [46945598092](https://github.com/juleszackaria-lab/Sudo-studio/actions/runs/46945598092) - success - **811 s** (commit 2045a52) |
| Dernier paquet reussi | run [46983824140](https://github.com/juleszackaria-lab/sudo-studio-packager/actions/runs/46983824140) - success - **1567 s** (2026-12-02) |
| Jobs de ce paquet | build **849 s**, smoke installe **383 s**, captures **117 s**, rendu panneaux **711 s** |
| Artefact installateur | `SudoStudio-Installer` = **380 436 454 octets** (portable : 439 767 812) |
| Epingles actuelles du packager | `SUDO_STUDIO_REF=acfce78b...`, `BACKEND_RUN_ID=46945584684`, `RUNTIME_RUN_ID=46945598092` |

Consequence directe : **un paquet lance aujourd hui emballerait E1-1**, pas
E1-2 ni E1-3. Les epingles 01/02 pointent meme sur un commit plus ancien
(`acfce78b`), pas sur la tete de main (`a83f225`).

---

## 3. La chaine exacte a executer (4 etapes, dans cet ordre)

1. **pousser** E1-2 + E1-3 sur `main` de `Sudo-studio` ;
2. attendre que **01** et **02** soient verts **sur ce commit** (sans eux, le
   packager refuse : il compare `head_sha` des runs a `SUDO_STUDIO_REF`) ;
3. **mettre a jour les trois epingles** de `.github/workflows/03-package.yml`
   dans `sudo-studio-packager` (les trois ensemble, sinon refus) ;
4. **lancer** " SudoStudio Stable Build " sur `main`, puis relever : URL du run,
   taille de l installateur, SHA256 **complet (64)**, SHA du manifeste, resultat
   de la fumee.

Le script `scripts/e1/push-and-package.ps1` fait **ces 4 etapes en une
commande**, avec ton jeton, et imprime a la fin l URL, la taille et le SHA256 :

```powershell
$env:GH_TOKEN = 'ghp_...'     # droits : Contents RW + Actions RW sur les DEUX depots
cd C:\chemin\vers\Sudo-studio
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\e1\push-and-package.ps1
```

Il applique d abord `E1-3.bundle` s il est present (sinon il pousse l etat du
depot), attend 01 puis 02, met a jour les epingles, lance le paquet, attend la
fin et calcule le SHA256 complet de l installateur telecharge.

---

## 4. Correction importante sur mon propre livrable E1-3

En lisant `03-package.yml` (depot packager), j ai decouvert que **le packager
ne se sert pas de `installer.iss` du depot** : l etape 17 **genere** son propre
`installer.iss` (`Source: "build\SudoStudio\*"` + `recursesubdirs`).

Donc :

- mon garde `#if !FileExists(...) #error` dans `installer.iss` du depot
  **ne protege pas le paquet reel** ;
- en revanche le manifeste **est** ecrit dans `build\SudoStudio` (etape 16b,
  avant ISCC) et **est** embarque par le `*` recursif : c est pourquoi la fumee
  du run 46983824140 passe (`build-manifest` + `build-manifest-log`).

Le garde a donc ete prepare **la ou il compte** :
`patches/03-package-manifest-guard.patch` (depot packager) ajoute

- une ligne `[Files]` explicite pour `build-manifest.json` dans l `installer.iss`
  genere ;
- un refus net si le manifeste n est pas dans `build\SudoStudio` avant ISCC.

A appliquer ainsi (le script ci-dessus peut le faire a ta place) :

```powershell
cd C:\chemin\vers\sudo-studio-packager
git apply .\03-package-manifest-guard.patch
git commit -am "E1-3: paquet refuse sans manifeste de build"
git push origin main
```

---

## 5. Ce que ce document ne prouve pas

- Il ne prouve **pas** que le prochain paquet sera vert : je n ai pas pu
  l executer. Il prouve ce qui est dans GitHub aujourd hui et ce qui manque.
- Le SHA256 de l installateur actuel **n a pas pu etre calcule** : l artefact
  exige un jeton (401 ci-dessus). Je ne l invente pas.
- Les durees 01/02 citees viennent du dernier run vert **a la date du 2026-12-02** ;
  un nouveau run sur ta machine peut differer (cache, charge des runners).
