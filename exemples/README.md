# Exemples E3-2 : un serveur MCP et un skill, utilisables tout de suite

Deux exemples livres avec le produit, pour prouver que les extensions sont
reellement utilisees par l'agent (et pas seulement affichees).

## 1. Serveur MCP local (stdio, sans Internet)

`mcp-documents/server.js` expose deux outils :
- `chercher_documents` : cherche une phrase dans les `.md` / `.txt` du projet ;
- `lister_documents` : liste les documents du projet.

Installation (une fois, hors ligne) :

```bash
node exemples/installer.js --home <dossier agent> --root <projet>
```

Ou a la main, dans `<dossier agent>/mcp.json` :

```json
{
  "servers": {
    "documents": {
      "transport": "stdio",
      "command": "node",
      "args": ["<chemin absolu>/exemples/mcp-documents/server.js", "--root", "<projet>"],
      "description": "Recherche dans les documents du projet"
    }
  }
}
```

## 2. Skill d'exemple

`skills/revue-cahier/SKILL.md` : relit un cahier des charges et rend les
exigences avec leur statut et leur preuve. Il s'installe dans
`<dossier agent>/skills/revue-cahier/SKILL.md` et s'active dans
Agent Extensions > Skills (ou via `installer.js`).

## Ce que l'agent en fait

Le moteur lit seulement le NOM et UNE ligne de description. Le contenu complet
du skill n'est charge qu'au moment ou il est choisi, et jamais au-dela de 25 %
de la fenetre de contexte (voir `sudo-agent/src/skills.js`).

Pour les serveurs MCP, le petit modele n'ecrit pas de JSON : le moteur propose
les serveurs, puis les outils, puis remplit les arguments champ par champ et
demande l'autorisation (voir `sudo-agent/src/extensionsGuide.js`).
