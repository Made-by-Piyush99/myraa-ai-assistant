#!/data/data/com.termux/files/usr/bin/bash
# ==============================================================================
# MYRAA Mobile Companion v2.0.0 — 1-Tap Termux Updater & Launcher
# ==============================================================================

echo "=================================================="
echo "     🌸 MYRAA Mobile v2.0.0 (Termux Edition) 🌸   "
echo "=================================================="
echo ""

# Ensure we are in the mobile/ directory
cd "$(dirname "$0")" || exit 1

# Ensure Node.js and Git are installed in Termux
if ! command -v node &> /dev/null || ! command -v git &> /dev/null; then
    echo "[*] Installing required Termux packages (git, nodejs)..."
    pkg update -y && pkg install git nodejs -y
fi

# Safely sync latest updates from GitHub without losing secrets.json or local memories
if command -v git &> /dev/null && git rev-parse --is-inside-work-tree &> /dev/null; then
    echo "[*] Checking GitHub for MYRAA Mobile updates..."
    if [ -f "memories.json" ]; then
        cp memories.json .memories.backup.json 2>/dev/null || true
    fi
    git fetch origin main --quiet 2>/dev/null || true
    if ! git pull --ff-only origin main --quiet 2>/dev/null; then
        git pull --rebase --autostash origin main --quiet 2>/dev/null || true
    fi
    if [ -f ".memories.backup.json" ]; then
        if [ -s ".memories.backup.json" ] && [ ! -s "memories.json" ]; then
            mv .memories.backup.json memories.json 2>/dev/null || true
        else
            rm -f .memories.backup.json 2>/dev/null || true
        fi
    fi
fi

# Install or upgrade lightweight dependencies whenever package.json changed or SDK is outdated
NEED_NPM_INSTALL=0
if [ ! -d "node_modules" ]; then
    NEED_NPM_INSTALL=1
elif ! node -e "import('@google/genai').then(m => process.exit(m.Behavior && m.GoogleGenAI ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then
    NEED_NPM_INSTALL=1
elif [ -f ".pkg_version_stamp" ] && [ "$(cat .pkg_version_stamp)" != "$(node -e 'console.log(JSON.parse(require("fs").readFileSync("./package.json","utf8")).version)')" ]; then
    NEED_NPM_INSTALL=1
elif [ ! -f ".pkg_version_stamp" ]; then
    NEED_NPM_INSTALL=1
fi

if [ "$NEED_NPM_INSTALL" -eq 1 ]; then
    echo "[*] Installing / upgrading lightweight Node dependencies..."
    npm install --omit=dev --no-audit --no-fund
    node -e 'console.log(JSON.parse(require("fs").readFileSync("./package.json","utf8")).version)' > .pkg_version_stamp 2>/dev/null || true
fi

echo ""
echo "[*] Starting MYRAA v2.0.0 Voice & 3D Companion Server..."
echo "--------------------------------------------------"
echo " Open Google Chrome on your phone and visit:"
echo " 👉 http://localhost:3000"
echo "--------------------------------------------------"
echo " Press Ctrl + C to stop."
echo ""

node server.js
