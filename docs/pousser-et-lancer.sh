#!/usr/bin/env bash
# Sudo Studio — pousser le commit R1+R23 sur main et lancer les runs de paquet.
#
# Usage (depuis n'importe où) :
#   bash /home/user/pousser-et-lancer.sh
#
# Jeton : NE LE COLLEZ PAS DANS LE CHAT. Déposez-le dans un fichier du bac à sable :
#   echo "ghp_votre_jeton" > /home/user/.gh-token && chmod 600 /home/user/.gh-token
# puis relancez ce script. Le jeton n'est jamais affiché.
set -euo pipefail

REPO_DIR=${REPO_DIR:-/home/user/push-main}
REPO=${REPO:-juleszackaria-lab/Sudo-studio}
JETON_FICHIER=${JETON_FICHIER:-/home/user/.gh-token}

if [ ! -f "$JETON_FICHIER" ]; then
  echo "ARRET : aucun jeton trouvé dans $JETON_FICHIER"
  echo "  1) créez un jeton GitHub (scope: repo + workflow) sur https://github.com/settings/tokens"
  echo "  2) echo \"VOTRE_JETON\" > $JETON_FICHIER && chmod 600 $JETON_FICHIER"
  echo "  3) relancez : bash $0"
  exit 1
fi
JETON=$(tr -d ' \n\r\t' < "$JETON_FICHIER")
[ -n "$JETON" ] || { echo "ARRET : le fichier de jeton est vide"; exit 1; }

cd "$REPO_DIR"

echo "=== 1. état du dépôt"
git log --oneline -1
git status --short | head -5 || true

echo "=== 2. vérification que main local part bien du distant (avance rapide sinon on s'arrête)"
git fetch origin main >/dev/null 2>&1 || true
if ! git merge-base --is-ancestor origin/main HEAD; then
  echo "ARRET : main local n'est pas une avance rapide de origin/main."
  echo "       Ne forcez rien : il faut d'abord réconcilier (git pull --rebase origin main)."
  exit 1
fi
echo "OK : avance rapide"

echo "=== 3. push sur main (le jeton n'est pas affiché)"
git push "https://x-access-token:${JETON}@github.com/${REPO}.git" HEAD:main 2>&1 | sed -E 's#//[^@/]*@#//***@#'

echo "=== 4. déclenchement des runs"
API="https://api.github.com/repos/${REPO}"
AUTH=(-H "Authorization: Bearer ${JETON}" -H "Accept: application/vnd.github+json")

echo "--- 4a. suite de tests (00)"
curl -s -o /dev/null -w "  HTTP %{http_code}\n" -X POST "${API}/actions/workflows/00-test-suite.yml/dispatches" \
  "${AUTH[@]}" -d '{"ref":"main"}' || true

echo "--- 4b. y a-t-il des artefacts backend/runtime frais ? (sinon le paquet les réutilise)"
curl -s "${API}/actions/workflows?per_page=20" "${AUTH[@]}" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);[print('  ',w['path'],'->',w['state']) for w in d.get('workflows',[])]"

echo "--- 4c. paquet (03) — déclenché seulement si vous le demandez"
if [ "${LANCER_PAQUET:-0}" = "1" ]; then
  curl -s -o /dev/null -w "  03-package -> HTTP %{http_code}\n" -X POST "${API}/actions/workflows/03-package.yml/dispatches" \
    "${AUTH[@]}" -d '{"ref":"main"}' || true
else
  echo "  (non déclenché : relancez avec LANCER_PAQUET=1 bash $0 pour construire le paquet Windows)"
fi

echo "--- 4d. derniers runs"
curl -s "${API}/actions/runs?per_page=5" "${AUTH[@]}" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);[print('  ',r['name'],'|',r['status'],r['conclusion'],'|',r['created_at']) for r in d.get('workflow_runs',[])]"

echo "=== terminé. Suivi : https://github.com/${REPO}/actions"
