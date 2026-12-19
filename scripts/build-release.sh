#!/usr/bin/env bash
set -euo pipefail

VERSION="${1:-v1.0.0}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$ROOT_DIR/dist/releases"
STAGE_NAME="context-layer-local-${VERSION}"
STAGE_DIR="$OUT_DIR/$STAGE_NAME"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/canvas" "$STAGE_DIR/plugins" "$STAGE_DIR/extensions" "$STAGE_DIR/docs"

cp "$ROOT_DIR/apps/knowledge-canvas/index.html" "$STAGE_DIR/canvas/index.html"
cp -R "$ROOT_DIR/plugins/antigravity-context-layer" "$STAGE_DIR/plugins/"
cp -R "$ROOT_DIR/extensions/universal-mcp" "$STAGE_DIR/extensions/"
mkdir -p "$STAGE_DIR/extensions/vscode-context-layer"
cp "$ROOT_DIR/extensions/vscode-context-layer/package.json" "$STAGE_DIR/extensions/vscode-context-layer/"
cp -R "$ROOT_DIR/extensions/vscode-context-layer/dist" "$STAGE_DIR/extensions/vscode-context-layer/"
cp -R "$ROOT_DIR/docs/LOCAL_CLOUD_HYBRID.md" "$STAGE_DIR/docs/"
cp "$ROOT_DIR/README.md" "$STAGE_DIR/README.md"

cat > "$STAGE_DIR/start-canvas.sh" <<'EOF'
#!/usr/bin/env bash
PORT="${1:-8788}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/canvas"
echo "Starting Context Layer Visual Canvas on http://localhost:${PORT}/"
python3 -m http.server "$PORT" --directory "$DIR"
EOF
chmod +x "$STAGE_DIR/start-canvas.sh"
chmod +x "$STAGE_DIR/extensions/universal-mcp/install.sh"

(cd "$OUT_DIR" && tar -czf "${STAGE_NAME}.tar.gz" "$STAGE_NAME" && zip -qr "${STAGE_NAME}.zip" "$STAGE_NAME")
echo "Built release archives:"
ls -lh "$OUT_DIR/${STAGE_NAME}.tar.gz" "$OUT_DIR/${STAGE_NAME}.zip"
