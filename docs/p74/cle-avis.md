# Clé d'avis signés : état réel et procédure

## État au 2026-09-24 (honnête)

- `sudo-ai-extension/src/utils/advisorySig.js` contient
  `ADVISORY_PUBLIC_KEY_SPKI_B64 = 'PENDING-MAINTAINER-KEYGEN'` : **aucune clé
  publique de production n'est embarquée**.
- Conséquence, codée et testée : `publicKeyConfigured()` renvoie `false`,
  `importDisabledReason()` renvoie un motif explicite, et
  `assertImportable()` refuse **tout** paquet avec le code `import_disabled`.
  Le panneau Sécurité affiche ce motif et n'ouvre aucune boîte de sélection de
  fichier.
- Autrement dit : **la fonction d'import d'avis signés est désactivée, et le
  produit le dit**. Ce n'est pas une fonctionnalité vendue.

## Procédure de génération sur le PC (à faire par le mainteneur, hors CI)

Ces commandes se lancent sur le PC du mainteneur, jamais dans le dépôt (la clé
privée ne doit **jamais** être committée).

```powershell
# 1. Generer la paire Ed25519 (une seule fois, pour toute la duree de vie du produit)
node -e "const c=require('crypto'),f=require('fs');const{publicKey,privateKey}=c.generateKeyPairSync('ed25519');fs.writeFileSync('advisory-private.pem',privateKey.export({format:'pem',type:'pkcs8'}));fs.writeFileSync('advisory-public.b64',publicKey.export({format:'der',type:'spki'}).toString('base64'));console.log('cle publique :');console.log(fs.readFileSync('advisory-public.b64','utf8'))"

# 2. Mettre la cle publique dans le code (chaine base64 sur UNE ligne)
#    sudo-ai-extension/src/utils/advisorySig.js :
#      const ADVISORY_PUBLIC_KEY_SPKI_B64 = '<coller ici>';

# 3. Verifier que l import repasse en mode actif (le motif doit etre null)
node -e "const a=require('./sudo-ai-extension/src/utils/advisorySig');console.log('configuree=',a.publicKeyConfigured(),'motif=',a.importDisabledReason())"

# 4. Stocker la cle privee HORS du depot (coffre, support chiffre), puis
#    supprimer advisory-private.pem du disque de travail.
```

## Ce qui reste non prouvé

- Aucun avis signé n'a été généré ni vérifié de bout en bout dans cette
  version : la chaîne de signature existe (verify/assertImportable) mais n'a
  jamais servi en production.
- La rotation de clé n'est pas outillée (`ADVISORY_KEY_ID` est figé).
