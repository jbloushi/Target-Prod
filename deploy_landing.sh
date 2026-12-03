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
# Safety: refuses to run unless the server's current commit is part of the landing
# branch, i.e. the landing was built on top of exactly the code that is live. If the
# server moved on (new release), rebase the landing branch onto it first.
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
if ! git merge-base --is-ancestor HEAD "$REF"; then
  echo "❌ The server is on $LIVE ($(git rev-parse --abbrev-ref HEAD)), which is NOT part of $REF."
  echo "   The landing branch was built on different code. Rebase it onto $LIVE, push, then retry."
  exit 1
fi
echo "✔︎ $REF is built on top of the live commit $LIVE"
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
