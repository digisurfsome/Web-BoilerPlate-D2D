#!/usr/bin/env node
/**
 * Claude Token Gauge — Real-time token usage monitor for Claude Code sessions.
 *
 * Runs a lightweight HTTP server that receives OpenTelemetry metrics exported
 * by Claude Code CLI (`OTEL_METRICS_EXPORTER=otlp`).  Renders a live terminal
 * dashboard showing per-session token consumption with configurable warning
 * thresholds so you know when you're approaching context-window degradation.
 *
 * Usage:
 *   node gauge.mjs                       # defaults: port 4318, 50% warn
 *   node gauge.mjs --port 4318 --warn 50
 *   GAUGE_WARN=40 node gauge.mjs
 *
 * Then in another terminal, start Claude Code with:
 *   export CLAUDE_CODE_ENABLE_TELEMETRY=1
 *   export OTEL_METRICS_EXPORTER=otlp
 *   export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
 *   claude
 */

import http from "node:http";
import { Buffer } from "node:buffer";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const CONTEXT_WINDOW = 200_000; // Opus 4.6 context window in tokens
const DEFAULT_PORT = 4318;
const DEFAULT_WARN_PCT = 50;

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

const PORT = parseInt(flag("port", process.env.GAUGE_PORT ?? DEFAULT_PORT), 10);
const WARN_PCT = parseInt(flag("warn", process.env.GAUGE_WARN ?? DEFAULT_WARN_PCT), 10);
const DEBUG = args.includes("--debug");

// ---------------------------------------------------------------------------
// Session store — tracks token usage per session
// ---------------------------------------------------------------------------
/** @type {Map<string, {input:number, output:number, cacheRead:number, cacheCreation:number, lastSeen:Date, name:string}>} */
const sessions = new Map();

// When we can't determine a session ID we lump everything under "default"
const DEFAULT_SESSION = "current";

function getSession(id) {
  if (!sessions.has(id)) {
    sessions.set(id, {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreation: 0,
      lastSeen: new Date(),
      name: id,
    });
  }
  return sessions.get(id);
}

// ---------------------------------------------------------------------------
// OTEL JSON metric ingestion (OTLP/HTTP JSON format)
// ---------------------------------------------------------------------------
/**
 * Parse an OTLP ExportMetricsServiceRequest JSON body and extract
 * claude_code.token.usage and claude_code.cost.usage data points.
 */
function ingestMetrics(body) {
  try {
    const data = JSON.parse(body);
    const resourceMetrics = data.resourceMetrics ?? data.resource_metrics ?? [];
    for (const rm of resourceMetrics) {
      // Try to pull session id from resource attributes
      let sessionId = DEFAULT_SESSION;
      const resAttrs = rm.resource?.attributes ?? [];
      for (const attr of resAttrs) {
        if (attr.key === "session.id" || attr.key === "claude_code.session_id") {
          sessionId = attr.value?.stringValue ?? attr.value?.string_value ?? DEFAULT_SESSION;
        }
      }

      const scopeMetrics = rm.scopeMetrics ?? rm.scope_metrics ?? [];
      for (const sm of scopeMetrics) {
        const metrics = sm.metrics ?? [];
        for (const metric of metrics) {
          const name = metric.name;
          if (!name?.startsWith("claude_code.")) continue;

          // Sum or gauge data points
          const points =
            metric.sum?.dataPoints ??
            metric.sum?.data_points ??
            metric.gauge?.dataPoints ??
            metric.gauge?.data_points ??
            [];

          for (const dp of points) {
            const value =
              dp.asInt ?? dp.as_int ?? dp.asDouble ?? dp.as_double ?? dp.value ?? 0;
            const dpAttrs = dp.attributes ?? [];

            // Per-data-point session override
            let dpSession = sessionId;
            let tokenType = null;
            for (const attr of dpAttrs) {
              if (attr.key === "session.id" || attr.key === "claude_code.session_id") {
                dpSession = attr.value?.stringValue ?? attr.value?.string_value ?? dpSession;
              }
              if (attr.key === "token_type" || attr.key === "type") {
                tokenType = attr.value?.stringValue ?? attr.value?.string_value ?? null;
              }
            }

            const session = getSession(dpSession);
            session.lastSeen = new Date();

            if (name === "claude_code.token.usage" && tokenType) {
              switch (tokenType) {
                case "input":
                  session.input = Number(value);
                  break;
                case "output":
                  session.output = Number(value);
                  break;
                case "cache_read":
                  session.cacheRead = Number(value);
                  break;
                case "cache_creation":
                  session.cacheCreation = Number(value);
                  break;
              }
            }

            if (DEBUG) {
              console.log(`  [metric] ${name} type=${tokenType} val=${value} session=${dpSession}`);
            }
          }
        }
      }
    }
  } catch (e) {
    if (DEBUG) console.error("Parse error:", e.message);
  }
}

// ---------------------------------------------------------------------------
// Terminal rendering
// ---------------------------------------------------------------------------
const GAUGE_WIDTH = 40;

function colorize(text, code) {
  return `\x1b[${code}m${text}\x1b[0m`;
}

function renderBar(ratio, width) {
  const filled = Math.round(ratio * width);
  const empty = width - filled;
  let color;
  if (ratio >= 0.75) color = "41"; // red bg
  else if (ratio >= WARN_PCT / 100) color = "43"; // yellow bg
  else color = "42"; // green bg

  return `\x1b[${color}m${" ".repeat(filled)}\x1b[47m${" ".repeat(empty)}\x1b[0m`;
}

function formatTokens(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

function render() {
  // Move cursor to top-left and clear screen
  process.stdout.write("\x1b[2J\x1b[H");

  const now = new Date();
  console.log(colorize("  CLAUDE TOKEN GAUGE", "1;36"));
  console.log(colorize(`  ${now.toLocaleTimeString()}  |  warn: ${WARN_PCT}%  |  window: ${formatTokens(CONTEXT_WINDOW)}`, "90"));
  console.log("");

  if (sessions.size === 0) {
    console.log(colorize("  Waiting for metrics from Claude Code...", "33"));
    console.log("");
    console.log("  Start Claude Code with:");
    console.log(colorize("    export CLAUDE_CODE_ENABLE_TELEMETRY=1", "37"));
    console.log(colorize("    export OTEL_METRICS_EXPORTER=otlp", "37"));
    console.log(colorize(`    export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:${PORT}`, "37"));
    console.log(colorize("    claude", "37"));
    console.log("");
    return;
  }

  // Sort sessions by most recent first
  const sorted = [...sessions.entries()].sort(
    (a, b) => b[1].lastSeen - a[1].lastSeen
  );

  for (const [id, s] of sorted) {
    const totalInput = s.input + s.cacheRead + s.cacheCreation;
    const totalAll = totalInput + s.output;
    const contextRatio = totalInput / CONTEXT_WINDOW;
    const pct = (contextRatio * 100).toFixed(1);

    // Stale indicator (>5 min since last metric)
    const ageSec = (now - s.lastSeen) / 1000;
    const stale = ageSec > 300 ? colorize(" (stale)", "90") : "";

    // Session header
    const sessionLabel = id === DEFAULT_SESSION ? "Active Session" : `Session ${id.slice(0, 8)}`;
    console.log(colorize(`  ${sessionLabel}${stale}`, "1;37"));

    // Main context gauge
    const bar = renderBar(contextRatio, GAUGE_WIDTH);
    const pctColor = contextRatio >= WARN_PCT / 100 ? "1;31" : contextRatio >= 0.25 ? "1;33" : "1;32";
    console.log(`  Context: ${bar} ${colorize(`${pct}%`, pctColor)}`);

    // Warning line
    if (contextRatio >= WARN_PCT / 100) {
      console.log(colorize(`  !! ABOVE ${WARN_PCT}% THRESHOLD — context degradation risk !!`, "1;31"));
    } else if (contextRatio >= WARN_PCT / 100 - 0.1) {
      console.log(colorize(`  ~ approaching ${WARN_PCT}% threshold`, "33"));
    }

    // Token breakdown
    console.log(
      colorize("  Tokens: ", "90") +
        `input ${colorize(formatTokens(s.input), "37")}  ` +
        `output ${colorize(formatTokens(s.output), "37")}  ` +
        `cached ${colorize(formatTokens(s.cacheRead), "37")}  ` +
        `total ${colorize(formatTokens(totalAll), "1;37")}`
    );

    // Remaining budget
    const remaining = Math.max(0, CONTEXT_WINDOW - totalInput);
    console.log(
      colorize("  Budget: ", "90") +
        `${colorize(formatTokens(remaining), "1;32")} tokens remaining before ${WARN_PCT}% = ${colorize(formatTokens(Math.max(0, CONTEXT_WINDOW * (WARN_PCT / 100) - totalInput)), "1;33")}`
    );

    console.log("");
  }

  // Footer
  console.log(colorize("  Ctrl+C to quit  |  Metrics refresh every 2s", "90"));
}

// ---------------------------------------------------------------------------
// HTTP server — accepts OTLP/HTTP JSON on POST /v1/metrics
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  // Health check
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", sessions: sessions.size }));
    return;
  }

  // OTLP metrics endpoint (Claude Code sends to /v1/metrics)
  if (req.method === "POST" && (req.url === "/v1/metrics" || req.url === "/v1/traces" || req.url === "/")) {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      ingestMetrics(body);
      render();
      // OTLP expects a 200 with empty JSON
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    return;
  }

  // JSON API — for external dashboards / Tampermonkey scripts
  if (req.method === "GET" && req.url === "/api/sessions") {
    const out = {};
    for (const [id, s] of sessions) {
      const totalInput = s.input + s.cacheRead + s.cacheCreation;
      out[id] = {
        ...s,
        totalInput,
        totalAll: totalInput + s.output,
        contextPct: ((totalInput / CONTEXT_WINDOW) * 100).toFixed(1),
        remaining: Math.max(0, CONTEXT_WINDOW - totalInput),
      };
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out, null, 2));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
server.listen(PORT, () => {
  render(); // initial "waiting" screen
  // Re-render every 2 seconds even if no new metrics (for stale detection / clock)
  setInterval(render, 2000);
});

process.on("SIGINT", () => {
  console.log("\n  Gauge stopped.");
  process.exit(0);
});
