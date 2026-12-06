---
name: revue-cahier
version: 1.0.0
description: Relit un cahier des charges et rend la liste des exigences avec leur statut
---

# Revue de cahier des charges

A utiliser quand l'utilisateur demande de relire un cahier des charges, de
verifier qu'une demande est complete, ou de transformer une demande en liste
d'exigences verifiables.

## Methode (dans cet ordre)

1. Decouper la demande en exigences numerotees (R1, R2, ...). Une exigence =
   un comportement observable, pas une intention.
2. Marquer chaque exigence FAIT / PARTIEL / NON FAIT, avec la preuve :
   chemin de fichier, ligne de sortie de commande, ou test execute.
3. Lister a part ce qui sort du perimetre (deploiement, CI distante, materiel
   reel) et dire qui doit le faire.
4. Ne jamais ecrire "termine" si une exigence n'a pas de preuve.

## Format de sortie attendu

```
EXIGENCES
R1  <verbe + objet>            FAIT      <preuve : fichier:ligne ou commande>
R2  ...                        PARTIEL   <ce qui manque>
R3  ...                        NON FAIT  <raison>

HORS PERIMETRE
H1  ...                        a faire par l'utilisateur

VERDICT : COMPLET / INCOMPLET
```

## Pieges a eviter

- Un fichier cree n'est pas une exigence satisfaite : il faut la preuve que le
  comportement marche (test, sortie de commande, capture).
- Deux exigences qui se contredisent doivent etre signalees, pas lissees.
- Une exigence chiffree sans mesure doit etre marquee NON PROUVEE.
