#!/usr/bin/env bash
# Claude Token Gauge — quick setup
# Adds the required OTEL env vars to your shell profile so every Claude Code
# session automatically exports metrics to the gauge.

set -euo pipefail

PORT="${1:-4318}"

EXPORT_LINES="
# Claude Token Gauge — OTEL metrics export
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export OTEL_METRICS_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:${PORT}
"

# Detect shell profile
if [ -n "${ZSH_VERSION:-}" ] || [ -f "$HOME/.zshrc" ]; then
  PROFILE="$HOME/.zshrc"
elif [ -f "$HOME/.bashrc" ]; then
  PROFILE="$HOME/.bashrc"
else
  PROFILE="$HOME/.profile"
fi

echo ""
echo "  Claude Token Gauge Setup"
echo "  ========================"
echo ""

# Check if already configured
if grep -q "CLAUDE_CODE_ENABLE_TELEMETRY" "$PROFILE" 2>/dev/null; then
  echo "  Already configured in $PROFILE"
  echo "  To change the port, edit the OTEL_EXPORTER_OTLP_ENDPOINT line."
else
  echo "  Adding OTEL config to $PROFILE ..."
  echo "$EXPORT_LINES" >> "$PROFILE"
  echo "  Done."
fi

echo ""
echo "  Next steps:"
echo "    1. source $PROFILE        (or open a new terminal)"
echo "    2. node gauge.mjs            (start the gauge in one terminal)"
echo "    3. claude                     (start Claude Code in another)"
echo ""
echo "  The gauge will show real-time token usage at http://localhost:${PORT}"
echo "  JSON API available at http://localhost:${PORT}/api/sessions"
echo ""
