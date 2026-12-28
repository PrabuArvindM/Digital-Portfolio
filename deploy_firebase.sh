#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

echo "Preparing clean firebase_public directory..."
rm -rf firebase_public
mkdir -p firebase_public
cp index.html firebase_public/
cp -R static firebase_public/static

# Append cache-busting query string in firebase_public/index.html so browsers
# immediately fetch the latest CSS/JS after deployments.
CACHE_BUST="$(date +%Y%m%d%H%M%S)"
python3 -c "
from pathlib import Path
import re
p = Path('firebase_public/index.html')
html = p.read_text(encoding='utf-8')
html = re.sub(r'(/static/(?:css|js)/[a-zA-Z0-9_.-]+\.(?:css|js))', r'\1?v=${CACHE_BUST}', html)
p.write_text(html, encoding='utf-8')
"

FIREBASE_BIN="${FIREBASE_BIN:-$HOME/.npm-global/bin/firebase}"
if ! command -v "$FIREBASE_BIN" >/dev/null 2>&1; then
  FIREBASE_BIN="firebase"
fi

echo "Deploying Firestore rules & Firebase Hosting to prabu-arvind-portfolio..."
"$FIREBASE_BIN" deploy --only hosting,firestore --project prabu-arvind-portfolio
