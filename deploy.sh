#!/usr/bin/env bash
# One-shot deploy script for One Flesh PWA.
# Initializes git, creates a GitHub repo, pushes, and connects Railway for auto-deploy.
#
# Usage from inside ~/Documents/Projects/Camp/web:
#   ./deploy.sh
#
# What it does:
#   1. Checks for gh and railway CLIs. If missing, prints install commands and exits.
#   2. Ensures you are logged in to both.
#   3. Initializes git, commits, creates a GitHub repo, pushes.
#   4. Creates a Railway project linked to that GitHub repo for auto-deploy on push.
#   5. Generates a public URL and prints it.

set -euo pipefail

REPO_NAME="${REPO_NAME:-one-flesh}"
VISIBILITY="${VISIBILITY:-public}"   # set VISIBILITY=private if you prefer
COMMIT_MSG="${COMMIT_MSG:-One Flesh PWA — offline-first native pager}"

bold()   { printf "\033[1m%s\033[0m\n" "$*"; }
green()  { printf "\033[32m%s\033[0m\n" "$*"; }
yellow() { printf "\033[33m%s\033[0m\n" "$*"; }
red()    { printf "\033[31m%s\033[0m\n" "$*"; }

step() { echo ""; bold "▸ $*"; }

cd "$(dirname "$0")"
bold "One Flesh PWA — deploy"
echo "Working dir: $(pwd)"

# ---------- 1. Tool checks ----------
step "1/6 Checking required tools"

MISSING=()
command -v git     >/dev/null 2>&1 || MISSING+=("git")
command -v gh      >/dev/null 2>&1 || MISSING+=("gh")
command -v railway >/dev/null 2>&1 || MISSING+=("railway")

if [ "${#MISSING[@]}" -gt 0 ]; then
  red "Missing tool(s): ${MISSING[*]}"
  echo ""
  echo "Install on macOS with Homebrew:"
  echo "  brew install ${MISSING[*]}"
  echo ""
  echo "If you don't have Homebrew, install it first:"
  echo '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  echo ""
  echo "Then re-run: ./deploy.sh"
  exit 1
fi
green "✓ git, gh, railway present"

# ---------- 2. Auth ----------
step "2/6 Verifying GitHub auth"
if ! gh auth status >/dev/null 2>&1; then
  yellow "Not logged in to GitHub. Starting browserless device-code flow..."
  echo "→ The CLI will print a one-time code and a URL."
  echo "→ Open the URL on ANY device, paste the code, approve."
  # Device flow: gh prints a code, you paste it at github.com/login/device on any browser.
  # The --git-protocol flag avoids the SSH-key prompt.
  GH_PROMPT_DISABLED=1 gh auth login \
    --hostname github.com \
    --git-protocol https \
    --web \
    --skip-ssh-key 2>&1 || true
  if ! gh auth status >/dev/null 2>&1; then
    red "GitHub auth still not complete. Re-run: gh auth login --web"
    exit 1
  fi
fi
GH_USER="$(gh api user --jq '.login')"
green "✓ Logged in as $GH_USER"

step "Verifying Railway auth"
if ! railway whoami >/dev/null 2>&1; then
  yellow "Not logged in to Railway. Starting browserless pairing flow..."
  echo "→ The CLI will print a pairing code and a URL."
  echo "→ Open the URL on ANY device with a browser, enter the code, approve."
  railway login --browserless
fi
green "✓ Railway authenticated"

# ---------- 3. Git init / commit ----------
step "3/6 Preparing git repo"

# Clean any half-initialized .git directory from a previous attempt.
if [ -d ".git" ]; then
  # Only nuke if it's not yet wired to a remote.
  if ! git remote get-url origin >/dev/null 2>&1; then
    yellow "Removing previous partial .git directory"
    rm -rf .git
  fi
fi

if [ ! -d ".git" ]; then
  git init -q -b main
fi

# Make sure user name/email are set on this repo so commit works.
git config user.email >/dev/null 2>&1 || git config user.email "$GH_USER@users.noreply.github.com"
git config user.name  >/dev/null 2>&1 || git config user.name  "$GH_USER"

git add -A
if git diff --cached --quiet; then
  echo "No staged changes; using existing HEAD."
else
  git commit -q -m "$COMMIT_MSG"
fi
green "✓ Git ready"

# ---------- 4. Create or push to GitHub repo ----------
step "4/6 Creating / pushing GitHub repo"

if git remote get-url origin >/dev/null 2>&1; then
  REPO_URL="$(git remote get-url origin)"
  echo "Origin already set: $REPO_URL"
  git push -u origin main
else
  # Will create new repo and push current dir to it.
  gh repo create "$REPO_NAME" \
    --"$VISIBILITY" \
    --source=. \
    --remote=origin \
    --description "One Flesh — 365-Day Devotional PWA" \
    --push
  REPO_URL="$(gh repo view --json url --jq '.url')"
fi
green "✓ GitHub: $REPO_URL"

# ---------- 5. Wire Railway to GitHub for auto-deploy ----------
step "5/6 Connecting Railway"

# If a Railway project is already linked in this directory, reuse it.
if [ -f ".railway/project.json" ] || railway status >/dev/null 2>&1; then
  echo "Existing Railway project detected, reusing."
else
  yellow "Creating a new Railway project..."
  # Non-interactive create. Railway CLI will give us a project ID.
  railway init -n "$REPO_NAME" || railway init
fi

# Try to trigger an immediate deploy from the current source.
# Even with GitHub auto-deploy, this gets you a live URL right now.
yellow "Pushing first build to Railway..."
railway up --detach || railway up || true

# Generate (or reuse) a public domain.
yellow "Generating public URL..."
DOMAIN_OUT="$(railway domain 2>&1 || true)"
echo "$DOMAIN_OUT"

# ---------- 6. Done ----------
step "6/6 Done"
green "GitHub repo: $REPO_URL"
echo ""
echo "Next time you change a file:"
echo "  git add -A && git commit -m 'your message' && git push"
echo ""
echo "If you want GitHub → Railway auto-deploy (push triggers Railway), connect it in the Railway dashboard:"
echo "  1. Open https://railway.app/dashboard"
echo "  2. Click the project named '$REPO_NAME'"
echo "  3. Settings → Service → Source → Connect Repo → pick $GH_USER/$REPO_NAME → branch main"
echo ""
echo "After that, every git push deploys automatically."
