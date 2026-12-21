#!/bin/bash
# Déploiement By Excellence sur Gandi Simple Hosting (SFTP/SSH via rsync).
#
#   npm run deploy:gandi:production        # build du front + envoi du front et du back
#   npm run deploy:gandi:dry               # simulation : liste ce qui serait envoyé, n'envoie rien
#
# Options : --dry-run  --skip-build  --install (npm ci --omit=dev sur le serveur)  --yes
# Ce qui n'est JAMAIS envoyé : .env, /private/env.sh, node_modules, uploads, .git.
# Sur le serveur, rien n'est supprimé hors de server/, constants/ et scripts/.
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_DIR="${FRONTEND_DIR:-$(cd "$BACKEND_DIR/../by-excellence" && pwd)}"

GANDI_HOST="${GANDI_HOST:-sftp.sd3.gpaas.net}"
GANDI_USER="${GANDI_USER:-0f15bcfa-1a62-11f1-b117-00163eada87b}"
GANDI_REMOTE_DIR="${GANDI_REMOTE_DIR:-/lamp0/web/vhosts/default}"
GANDI_SSH_KEY="${GANDI_SSH_KEY:-$HOME/.ssh/byexcellenceas}"   # clé enregistrée chez Gandi (nom : byexcellenceas)
GANDI_RESTART_CMD="${GANDI_RESTART_CMD:-}"   # commande optionnelle lancée en SSH après l'envoi

DRY=0; SKIP_BUILD=0; INSTALL=0; YES=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --install) INSTALL=1 ;;
    --yes|-y) YES=1 ;;
    *) echo "Option inconnue : $arg" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mErreur : %s\033[0m\n' "$*" >&2; exit 1; }

command -v rsync >/dev/null || die "rsync introuvable."
[ -d "$FRONTEND_DIR" ] || die "Front introuvable : $FRONTEND_DIR (variable FRONTEND_DIR)."

# --- 1. Build du front -------------------------------------------------------
if [ "$SKIP_BUILD" = 0 ]; then
  say "Build du front ($FRONTEND_DIR)"
  (cd "$FRONTEND_DIR" && npm run build)
fi
[ -f "$FRONTEND_DIR/build/index.html" ] || die "build/index.html absent : lance le build (retire --skip-build)."

# --- 2. Connexion SSH (une seule saisie de mot de passe grâce à ControlMaster) -
CTL="$(mktemp -u /tmp/byex-deploy-XXXXXX)"
SSH_OPTS=(-o ControlMaster=auto -o ControlPath="$CTL" -o ControlPersist=120 -o StrictHostKeyChecking=accept-new)
[ -n "$GANDI_SSH_KEY" ] && SSH_OPTS+=(-i "${GANDI_SSH_KEY/#\~/$HOME}" -o IdentitiesOnly=yes)
SSH_CMD="ssh ${SSH_OPTS[*]}"
TARGET="$GANDI_USER@$GANDI_HOST"
trap 'ssh -O exit -o ControlPath="$CTL" "$TARGET" >/dev/null 2>&1 || true' EXIT

RSYNC=(rsync -rltvz --human-readable --itemize-changes -e "$SSH_CMD")
[ "$DRY" = 1 ] && RSYNC+=(--dry-run)

say "Cible : $TARGET:$GANDI_REMOTE_DIR$([ "$DRY" = 1 ] && echo '  (SIMULATION)')"
if [ "$DRY" = 0 ] && [ "$YES" = 0 ]; then
  read -r -p "Déployer en PRODUCTION (byexcellence-as.com) ? [o/N] " ans
  [[ "$ans" =~ ^[oOyY]$ ]] || die "Annulé."
fi

ssh "${SSH_OPTS[@]}" "$TARGET" "test -d '$GANDI_REMOTE_DIR'" || die "Dossier distant introuvable : $GANDI_REMOTE_DIR"

# --- 2b. Double authentification admin : la clé doit déjà être sur le serveur ----
# On lit seulement la LONGUEUR de la clé dans /private/env.sh, jamais sa valeur.
say "Vérification de TWO_FACTOR_ENCRYPTION_KEY sur le serveur"
KEYLEN="$(ssh "${SSH_OPTS[@]}" "$TARGET" 'for f in /private/env.sh /srv/data/web/vhosts/default/private/env.sh /lamp0/private/env.sh /srv/data/web/vhosts/default/.env /lamp0/web/vhosts/default/.env; do if [ -f "$f" ]; then . "$f" >/dev/null 2>&1; echo "${#TWO_FACTOR_ENCRYPTION_KEY}"; exit 0; fi; done; echo -1' 2>/dev/null || echo -1)"
if [ "${KEYLEN:--1}" -ge 32 ] 2>/dev/null; then
  echo "TWO_FACTOR_ENCRYPTION_KEY présente ($KEYLEN caractères)."
else
  printf '\033[1;33mATTENTION : TWO_FACTOR_ENCRYPTION_KEY absente ou < 32 caractères dans /private/env.sh.\033[0m\n'
  echo "Sans elle, la double authentification des administrateurs reste DÉSACTIVÉE (connexion par mot de passe seul)."
  echo "Ajoute dans /private/env.sh :  export TWO_FACTOR_ENCRYPTION_KEY=\"<32+ caractères aléatoires>\"  (ne jamais la changer ensuite)."
  if [ "$DRY" = 0 ] && [ "$YES" = 0 ]; then
    read -r -p "Continuer quand même ? [o/N] " ans2
    [[ "$ans2" =~ ^[oOyY]$ ]] || die "Annulé : ajoute d'abord la clé."
  fi
fi

# --- 3. Back-end -------------------------------------------------------------
say "Envoi du back-end"
cd "$BACKEND_DIR"
# Dossiers de code : miroir exact (supprime les fichiers retirés), tests et caches exclus.
for d in server constants scripts; do
  "${RSYNC[@]}" --delete --exclude 'tests/' --exclude '.DS_Store' --exclude '.env*' --exclude 'env.sh' --exclude 'private/' "$d/" "$TARGET:$GANDI_REMOTE_DIR/$d/"
done
# Fichiers racine : liste explicite, rien d'autre ne part.
"${RSYNC[@]}" server.js package.json package-lock.json "$TARGET:$GANDI_REMOTE_DIR/"

# --- 4. Front (build/) -------------------------------------------------------
# Pas de --delete : les anciens fichiers hachés restent pour les PWA encore sur l'ancienne version.
say "Envoi du front (build/)"
"${RSYNC[@]}" --exclude '.DS_Store' "$FRONTEND_DIR/build/" "$TARGET:$GANDI_REMOTE_DIR/build/"

# --- 5. Dépendances + redémarrage (optionnels) ---------------------------------
if [ "$DRY" = 0 ]; then
  if [ "$INSTALL" = 1 ]; then
    say "npm ci --omit=dev sur le serveur"
    ssh "${SSH_OPTS[@]}" "$TARGET" "cd '$GANDI_REMOTE_DIR' && npm ci --omit=dev"
  fi
  if [ -n "$GANDI_RESTART_CMD" ]; then
    say "Redémarrage : $GANDI_RESTART_CMD"
    ssh "${SSH_OPTS[@]}" "$TARGET" "$GANDI_RESTART_CMD"
  fi
fi

say "Terminé"
if [ "$DRY" = 1 ]; then
  echo "Simulation seulement : rien n'a été envoyé."
else
  cat <<MSG
Reste à faire :
  1. Redémarrer l'instance dans l'admin Gandi (nécessaire pour charger le nouveau back-end).
  2. Vérifier dans /tmp/byex-backend-startup.log : « provider_team_members table ready ».
  3. Si package.json a changé : relancer avec --install.
MSG
fi
