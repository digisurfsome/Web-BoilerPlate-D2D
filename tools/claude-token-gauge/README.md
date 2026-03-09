# Claude Token Gauge

Real-time terminal dashboard that monitors token usage in your Claude Code sessions. Zero dependencies — just Node.js.

```
  CLAUDE TOKEN GAUGE
  10:32:15 AM  |  warn: 50%  |  window: 200K

  Active Session
  Context: ██████████░░░░░░░░░░░░░░░░░░░░ 33.2%
  Tokens: input 42.1K  output 12.3K  cached 11.8K  total 66.2K
  Budget: 133.8K tokens remaining before 50% = 57.9K
```

## Quick Start

```bash
# Terminal 1 — Start the gauge
cd tools/claude-token-gauge
node gauge.mjs

# Terminal 2 — Start Claude Code with telemetry
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export OTEL_METRICS_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
claude
```

Or use the setup script to persist the env vars:

```bash
bash setup.sh
source ~/.zshrc  # or ~/.bashrc
```

## Options

```bash
node gauge.mjs --port 4318 --warn 50   # custom port & warning threshold
node gauge.mjs --debug                  # print raw metrics as they arrive
GAUGE_WARN=40 node gauge.mjs           # env var config
```

## How It Works

1. Claude Code exports OpenTelemetry metrics over HTTP (OTLP/JSON)
2. This tool runs a lightweight HTTP server that receives those metrics
3. It tracks `claude_code.token.usage` broken down by type (input/output/cache)
4. Renders a live terminal gauge showing context window consumption
5. Warns you when approaching your configured threshold (default 50%)

## Why 50%?

Context window degradation starts when the conversation gets long enough that the system begins compressing prior messages. Staying under 50% of the 200K window gives you comfortable headroom. Adjust with `--warn` to match your comfort level.

## JSON API

For integrating with external dashboards or your Tampermonkey scripts:

```
GET http://localhost:4318/api/sessions
```

Returns:
```json
{
  "current": {
    "input": 42100,
    "output": 12300,
    "cacheRead": 11800,
    "cacheCreation": 0,
    "totalInput": 53900,
    "totalAll": 66200,
    "contextPct": "26.9",
    "remaining": 146100
  }
}
```

## Rolling Window Tracking (Future)

The 5-hour rolling usage window on Max/Pro plans uses an opaque weighting formula that Anthropic hasn't published. The plan:

1. Use a Tampermonkey script on Claude Code web to periodically screenshot the usage bars
2. Correlate those snapshots with token usage data from this gauge
3. Over ~1 week of consistent usage, derive an approximate formula
4. Integrate that formula into this tool for estimated rolling window tracking

This gauge gives you the raw token data side of that calibration.
