#!/usr/bin/env bash
# Assemble l'arbre que Gandi exécute, le pousse en git, puis lance `deploy default.git`
# (le déploiement redémarre l'application et installe les dépendances).
#
#   npm run deploy:gandi:production         # TOUT : build du site + back-end, push + deploy
#   npm run deploy:gandi:server:production  # BACK-END seulement (le site déjà en ligne n'est pas touché)
#   npm run deploy:gandi:dry                # build + assemblage seulement, rien n'est envoyé
#
# Options : --server-only  --no-build (réutilise by-excellence/build)  --push
# Jamais envoyés : .env, private/env.sh, node_modules, uploads (restent sur le serveur).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FRONTEND_DIR="${FRONTEND_DIR:-$(cd "$ROOT/../by-excellence" && pwd)}"
DEST="$ROOT/.gandi-publish"
GANDI_USER="${GANDI_USER:-0f15bcfa-1a62-11f1-b117-00163eada87b}"
GANDI_HOST="${GANDI_HOST:-git.sd3.gpaas.net}"
GANDI_SSH="$GANDI_USER@$GANDI_HOST"
REMOTE="git+ssh://$GANDI_SSH/default.git"
GANDI_SSH_KEY="${GANDI_SSH_KEY:-$HOME/.ssh/byexcellenceas}"   # clé enregistrée chez Gandi (nom : byexcellenceas)
DO_BUILD=1
DO_PUSH=0
SERVER_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --no-build) DO_BUILD=0 ;;
    --push) DO_PUSH=1 ;;
    --server-only) SERVER_ONLY=1; DO_BUILD=0 ;;
    *) echo "Option inconnue : $arg (usage : publish-gandi.sh [--no-build] [--push])" >&2; exit 2 ;;
  esac
done

[ -n "$GANDI_SSH_KEY" ] && export GIT_SSH_COMMAND="ssh -i ${GANDI_SSH_KEY/#\~/$HOME} -o IdentitiesOnly=yes"
SSH_EXTRA=()
[ -n "$GANDI_SSH_KEY" ] && SSH_EXTRA=(-i "${GANDI_SSH_KEY/#\~/$HOME}" -o IdentitiesOnly=yes)

# Toujours pousser le code sur GitHub avant de déployer (seulement pour un vrai déploiement).
# Les changements non commités bloquent : on ne déploie jamais du code qui n'est pas dans git.
git_push_repo() {
  local dir="$1" label="$2"
  if [ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
    echo "Erreur : $label contient des changements non commités. Commite-les avant de déployer :" >&2
    git -C "$dir" status --short --untracked-files=no >&2
    exit 1
  fi
  echo "git push ($label : $(git -C "$dir" branch --show-current))"
  git -C "$dir" push -u origin HEAD
}
if [[ "$DO_PUSH" -eq 1 ]]; then
  git_push_repo "$ROOT" "back-end"
  [[ "$SERVER_ONLY" -eq 1 ]] || git_push_repo "$FRONTEND_DIR" "site"
fi

if [[ "$DO_BUILD" -eq 1 ]]; then
  (cd "$FRONTEND_DIR" && npm run build)
fi
if [[ "$SERVER_ONLY" -eq 0 ]]; then
  [ -f "$FRONTEND_DIR/build/index.html" ] || { echo "build/index.html absent : lance le build." >&2; exit 1; }
elif [ ! -f "$DEST/build/index.html" ]; then
  echo "Mode back-end seul : aucun site déjà publié dans .gandi-publish/build." >&2
  echo "Fais d'abord un déploiement complet : npm run deploy:gandi:production" >&2
  exit 1
fi

mkdir -p "$DEST"
# On garde .git pour que les pushes suivants restent de simples mises à jour de master.
shopt -s dotglob nullglob
for item in "$DEST"/*; do
  [[ "$(basename "$item")" == ".git" ]] && continue
  # Back-end seul : on garde le site (build/) tel qu'il a été publié la dernière fois.
  [[ "$SERVER_ONLY" -eq 1 && "$(basename "$item")" == "build" ]] && continue
  rm -rf "$item"
done
shopt -u dotglob nullglob

cp "$ROOT/server.js" "$ROOT/package.json" "$ROOT/package-lock.json" "$DEST/"
rsync -a --delete --exclude '.env*' --exclude 'env.sh' --exclude '__tests__/' --exclude 'tests/' --exclude '*.test.js' "$ROOT/server/" "$DEST/server/"
rsync -a --delete "$ROOT/constants/" "$DEST/constants/"
rsync -a --delete "$ROOT/scripts/" "$DEST/scripts/"
rsync -a --delete --exclude 'uploads/' "$ROOT/public/" "$DEST/public/"
[[ "$SERVER_ONLY" -eq 1 ]] || rsync -a --delete "$FRONTEND_DIR/build/" "$DEST/build/"

cat > "$DEST/.gitignore" <<'IGN'
node_modules/
public/uploads/
uploads/
private/
.env
.env.*
env.sh
env.gandi.sh
IGN

echo "Arbre Gandi assemblé dans .gandi-publish :"
find "$DEST" -maxdepth 1 ! -name .git | sed "s|$DEST|.|" | sort

if [[ "$DO_PUSH" -eq 0 ]]; then
  echo
  echo "Rien n'a été envoyé. Lance « npm run deploy:gandi:production » pour pousser et déployer."
  exit 0
fi

echo
echo "Rappel : la double authentification admin exige TWO_FACTOR_ENCRYPTION_KEY (32+ caractères) dans /private/env.sh sur Gandi."
echo "Elle n'est jamais envoyée par ce script (secret) : à ajouter par FTP si ce n'est pas déjà fait."

NAME="$(git -C "$ROOT" log -1 --format='%an')"
EMAIL="$(git -C "$ROOT" log -1 --format='%ae')"
[ -d "$DEST/.git" ] || git -C "$DEST" init -b master
git -C "$DEST" add -A
if git -C "$DEST" diff --cached --quiet; then
  echo "Rien de nouveau à publier."
else
  git -C "$DEST" -c user.name="$NAME" -c user.email="$EMAIL" commit -q -m "Publish By Excellence server and web build for Gandi."
fi

git -C "$DEST" remote remove gandi 2>/dev/null || true
git -C "$DEST" remote add gandi "$REMOTE"
git -C "$DEST" push -u gandi master

echo "Déploiement de default.git sur Gandi..."
ssh -o BatchMode=yes "${SSH_EXTRA[@]}" "$GANDI_SSH" 'deploy default.git'
echo "Terminé. Vérifie /tmp/byex-backend-startup.log : « provider_team_members table ready »."
echo "Si tu y vois « TWO_FACTOR_ENCRYPTION_KEY absente… », la double authentification admin n'est pas active : ajoute la clé dans /private/env.sh puis redémarre." 
