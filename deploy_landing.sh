#!/usr/bin/env bash
# ==============================================================================
# Target Logistics - LANDING PAGE ONLY deploy
#
# Updates just the landing-page files from a branch (default: feature/landing-page-prod),
# rebuilds the frontend into a temporary folder and swaps it in. The backend, the
# database, PM2 processes and the rest of the app are NOT touched.
#
#   bash deploy_landing.sh                 # deploy origin/feature/landing-page-prod
#   bash deploy_landing.sh origin/main     # deploy the landing from another ref
#   bash deploy_landing.sh --rollback      # put the previous frontend build back
#
# Safety: refuses to run unless the server's app code (everything except the landing
# files) is identical to the landing branch, so the rebuild can never pull in older or
# different app code. If production moves on, rebase the landing branch onto it first.
# Note: `deploy_vps.sh` resets to origin/main; production does NOT run main.
# ==============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FE="$ROOT/frontend"
BUILD="$FE/build"
PREV="$FE/build.prev"
NEXT="$FE/build.next"
# the only paths the landing page owns
PATHS=(
  frontend/index.html
  frontend/src/index.jsx
  frontend/src/appEntry.jsx
  frontend/src/landing
  frontend/public/landing
)

if [ "${1:-}" = "--rollback" ]; then
  [ -d "$PREV" ] || { echo "❌ No previous build at $PREV"; exit 1; }
  echo "↩️  Restoring previous frontend build..."
  rm -rf "$NEXT" && mv "$BUILD" "$NEXT" && mv "$PREV" "$BUILD" && rm -rf "$NEXT"
  # put the landing source files back to the checked-out commit as well
  cd "$ROOT"
  git reset -q HEAD -- "${PATHS[@]}" 2>/dev/null || true          # unstage what the deploy took
  git checkout HEAD -- frontend/index.html frontend/src/index.jsx 2>/dev/null || true
  git clean -fdq -- frontend/src/landing frontend/public/landing frontend/src/appEntry.jsx 2>/dev/null || true
  echo "✅ Rolled back. Live site is the previous build (no restart needed)."
  exit 0
fi

REF="${1:-origin/feature/landing-page-prod}"
cd "$ROOT"
echo "⬇️  Fetching $REF ..."
git fetch origin --quiet
git rev-parse --verify --quiet "$REF" >/dev/null || { echo "❌ Unknown ref: $REF"; exit 1; }
LIVE="$(git rev-parse --short HEAD)"
# Strict: every frontend file the landing does NOT own must be identical on the server
# and in $REF. (An ancestor check is not enough: an OLDER commit passes it too.)
if ! git diff --quiet HEAD "$REF" -- frontend      ':(exclude)frontend/index.html' ':(exclude)frontend/src/index.jsx'      ':(exclude)frontend/src/appEntry.jsx' ':(exclude)frontend/src/landing'      ':(exclude)frontend/public/landing' ':(exclude)frontend/package.json'      ':(exclude)frontend/package-lock.json'; then
  echo "❌ The server ($LIVE, $(git rev-parse --abbrev-ref HEAD)) runs different app code than $REF."
  git diff --stat HEAD "$REF" -- frontend ':(exclude)frontend/public/landing' ':(exclude)frontend/src/landing' | tail -3
  echo "   Rebase the landing branch onto $LIVE (the live commit), push, then retry. Nothing was changed."
  exit 1
fi
echo "✔︎ $REF matches the live app code at $LIVE (only landing files differ)"
echo "📄 Taking landing files from $(git rev-parse --short "$REF") ..."
git checkout "$REF" -- "${PATHS[@]}"

cd "$FE"
# the landing's 3D hero needs three.js; add it without rewriting package.json/lock
if [ ! -d node_modules/three ]; then
  echo "📦 Installing three.js ..."
  npm install --no-save --no-audit --no-fund three@0.170.0
fi

echo "🏗️  Building into $NEXT (live site stays up meanwhile) ..."
rm -rf "$NEXT"
npm run check:merge-markers
npx vite build --configLoader native --outDir build.next --emptyOutDir

echo "🔁 Swapping in the new build ..."
rm -rf "$PREV"
[ -d "$BUILD" ] && mv "$BUILD" "$PREV"
mv "$NEXT" "$BUILD"
echo "✅ Landing page deployed from $REF. Previous build kept for: bash deploy_landing.sh --rollback"
