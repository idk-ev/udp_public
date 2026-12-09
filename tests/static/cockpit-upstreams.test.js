/*
 * SPDX-License-Identifier: EUPL-1.2
 * © 2024–2026 Thomas Kieß and contributors
 */

/* Upstreams of the cockpit nginx (gui/docker/17-udp-upstreams.envsh): Compose
   keeps nginx' runtime resolution; in Kubernetes the chart's own Services are
   resolved once at container start (UDP_PIN_UPSTREAMS) and nginx gets the
   ClusterIP, so it never holds a resolver socket that can go stale. The
   script runs with sh and a stub getent (deterministic, no host resolver). */
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const ENVSH = "gui/docker/17-udp-upstreams.envsh";
const NGINX = read("platform/config/nginx/cockpit.conf.template");

const GW = "apisix.udp.svc.cluster.local:9080";
const CONN = "connectors.udp.svc.cluster.local:1880";

/* Answers like getent ahostsv4 of musl/glibc; logs every call next to itself.
   late.example resolves on the third attempt, mixed.example lists a non-IPv4
   line first. */
const GETENT_STUB = `#!/bin/sh
log="$(dirname "$0")/getent.log"
echo "$*" >> "$log"
[ "$1" = ahostsv4 ] || exit 2
case "$2" in
    apisix.udp.svc.cluster.local.) printf '10.43.0.10      STREAM %s\\n10.43.0.10      DGRAM  %s\\n' "$2" "$2" ;;
    connectors.udp.svc.cluster.local.) printf '10.43.0.11      STREAM %s\\n' "$2" ;;
    late.example.)
        [ "$(grep -c ' late.example.$' "$log")" -ge 3 ] || exit 2
        printf '10.43.0.13      STREAM %s\\n' "$2" ;;
    mixed.example.) printf 'fd00::1         STREAM %s\\n10.43.0.14      STREAM %s\\n' "$2" "$2" ;;
    *) exit 2 ;;
esac
`;

exports["entrypoint: upstreams resolved at runtime unless pinned at start"] = () => {
  const probe = spawnSync("sh", ["-c", "exit 0"]);
  if (probe.error) { console.log("    (skipped: no sh)"); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "udp-upstreams-"));
  fs.writeFileSync(path.join(dir, "17.envsh"), read(ENVSH));
  fs.writeFileSync(path.join(dir, "getent"), GETENT_STUB, { mode: 0o755 });
  const logFile = path.join(dir, "getent.log");
  /* Sourced like the nginx entrypoint does (set -e, and set -u from the
     image's 15-local-resolvers.envsh); the stub directory first on PATH.
     undefined = variable not set at all. */
  const run = vars => {
    fs.rmSync(logFile, { force: true });
    const env = Object.assign({}, process.env);
    for (const k of ["UDP_GATEWAY_UPSTREAM", "UDP_CONNECTORS_UPSTREAM", "UDP_PIN_UPSTREAMS", "UDP_PIN_ATTEMPTS", "UDP_PIN_DELAY"]) delete env[k];
    Object.assign(env, { UDP_GATEWAY_UPSTREAM: "apisix:9080", UDP_PIN_DELAY: "0" }, vars);
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
    const r = spawnSync("sh", ["-c", `set -eu; PATH="$PWD:$PATH"; . ./17.envsh >/dev/null; `
      + `printf '%s|%s|%s|%s' "$UDP_GATEWAY_UPSTREAM" "$UDP_CONNECTORS_UPSTREAM" "\${udp_ip-unset}" "$(command -v udp_is_ipv4 || echo gone)"`],
    { cwd: dir, env, encoding: "utf8" });
    const lookups = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean) : [];
    const [gw, conn, leftover, fn] = r.status === 0 ? r.stdout.split("|") : [];
    if (r.status === 0) {
      assert.strictEqual(leftover, "unset", "udp_ variables left behind in the entrypoint");
      assert.strictEqual(fn, "gone", "helper functions left behind in the entrypoint");
    }
    return { status: r.status, stderr: r.stderr, gw, conn, lookups };
  };
  try {
    // Compose: no list, nothing resolved, the values reach nginx unchanged.
    let r = run({ UDP_CONNECTORS_UPSTREAM: undefined });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual([r.gw, r.conn, r.lookups], ["apisix:9080", "connectors:1880", []]);
    r = run({ UDP_PIN_UPSTREAMS: "", UDP_GATEWAY_UPSTREAM: GW, UDP_CONNECTORS_UPSTREAM: CONN });
    assert.deepStrictEqual([r.status, r.gw, r.conn, r.lookups], [0, GW, CONN, []]);
    // The gateway is always checked, pinned or not: nothing but host:port
    // reaches the nginx configuration.
    for (const bad of ["apisix", "apisix:9080; return 200 injected", "apisix:9080/x"]) {
      r = run({ UDP_GATEWAY_UPSTREAM: bad });
      assert.notStrictEqual(r.status, 0, `accepted unpinned UDP_GATEWAY_UPSTREAM=${bad}`);
    }

    // Kubernetes: both pinned to the address, once each, IPv4 only.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM UDP_CONNECTORS_UPSTREAM", UDP_GATEWAY_UPSTREAM: GW, UDP_CONNECTORS_UPSTREAM: CONN });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual([r.gw, r.conn], ["10.43.0.10:9080", "10.43.0.11:1880"]);
    assert.deepStrictEqual(r.lookups, [`ahostsv4 ${GW.split(":")[0]}.`, `ahostsv4 ${CONN.split(":")[0]}.`]);
    // Only the listed one.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: GW, UDP_CONNECTORS_UPSTREAM: CONN });
    assert.deepStrictEqual([r.status, r.gw, r.conn, r.lookups.length], [0, "10.43.0.10:9080", CONN, 1]);
    // An address already: unchanged, no lookup.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: "10.43.0.99:9080" });
    assert.deepStrictEqual([r.status, r.gw, r.lookups], [0, "10.43.0.99:9080", []]);
    // A line that is no IPv4 address is skipped.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: "mixed.example:9080" });
    assert.deepStrictEqual([r.status, r.gw], [0, "10.43.0.14:9080"]);
    // Cluster DNS briefly unavailable at start: retried.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: "late.example:9080", UDP_PIN_ATTEMPTS: "5" });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual([r.gw, r.lookups.length], ["10.43.0.13:9080", 3]);

    // Never a silent fallback to runtime resolution: the container stops.
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: "nope.example:9080", UDP_PIN_ATTEMPTS: "3" });
    assert.notStrictEqual(r.status, 0, "unresolvable upstream accepted");
    assert.strictEqual(r.lookups.length, 3, "not retried UDP_PIN_ATTEMPTS times");
    assert.match(r.stderr, /cannot resolve nope\.example/);
    r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: "late.example:9080", UDP_PIN_ATTEMPTS: "2" });
    assert.notStrictEqual(r.status, 0, "resolved after more than UDP_PIN_ATTEMPTS lookups");
    for (const list of ["UDP_GATEWAY_UPSTREAM PATH", "UDP_TRUSTED_PROXIES", "*", "UDP_GATEWAY_UPSTREAM;x"]) {
      r = run({ UDP_PIN_UPSTREAMS: list, UDP_GATEWAY_UPSTREAM: GW });
      assert.notStrictEqual(r.status, 0, `accepted UDP_PIN_UPSTREAMS=${list}`);
    }
    for (const bad of ["apisix", "apisix:", "apisix:9080/x", "$(id):1", "a:b:1"]) {
      r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: bad });
      assert.deepStrictEqual([r.status !== 0, r.lookups], [true, []], `pinned invalid upstream ${bad}`);
    }
    for (const [attempts, delay] of [["0", "0"], ["x", "0"], ["3", "1.5"], ["3", "-1"]]) {
      r = run({ UDP_PIN_UPSTREAMS: "UDP_GATEWAY_UPSTREAM", UDP_GATEWAY_UPSTREAM: GW, UDP_PIN_ATTEMPTS: attempts, UDP_PIN_DELAY: delay });
      assert.notStrictEqual(r.status, 0, `accepted UDP_PIN_ATTEMPTS=${attempts} UDP_PIN_DELAY=${delay}`);
    }
    // The connector upstream stays checked with or without pinning.
    r = run({ UDP_CONNECTORS_UPSTREAM: "connectors" });
    assert.notStrictEqual(r.status, 0, "invalid UDP_CONNECTORS_UPSTREAM accepted");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

exports["cockpit nginx: every runtime-resolved upstream is one the entrypoint can pin"] = () => {
  // Pinning covers the resolver only if no other name reaches proxy_pass.
  const sets = [...NGINX.matchAll(/^\s*set \$(\w+) (.*);$/gm)].filter(m => /UPSTREAM|http:/.test(m[2]));
  assert(sets.length >= 6, `expected the gateway and connector upstream variables, found ${sets.length}`);
  for (const [line, name, value] of sets) {
    const expected = { gateway: "http://${UDP_GATEWAY_UPSTREAM}", connectors: "http://${UDP_CONNECTORS_UPSTREAM}" }[name];
    assert.strictEqual(value, expected, `unexpected upstream variable: ${line.trim()}`);
  }
  for (const [line, target] of NGINX.matchAll(/^\s*proxy_pass (\S+);$/gm)) {
    assert(/^\$(gateway|connectors)\b/.test(target) || target === "http://udp_gateway_hop",
      `proxy_pass to something the entrypoint cannot pin: ${line.trim()}`);
  }
  assert.match(NGINX, /upstream udp_gateway_hop \{\n\s+server 127\.0\.0\.1:8081;/);
  const docker = read("gui/Dockerfile");
  assert(docker.includes(`COPY --chmod=755 ${ENVSH} /docker-entrypoint.d/17-udp-upstreams.envsh`));
  assert(!/UDP_PIN_UPSTREAMS=/.test(docker), "the image must not pin by default (Compose)");
  assert(!read("platform/docker-compose.yml").includes("UDP_PIN_UPSTREAMS"), "Compose must keep runtime resolution");
};

/* Renders the chart when helm is installed (CI's chart job lints it). */
exports["helm: the chart's own Services are pinned, other upstreams are not"] = () => {
  const p = spawnSync("helm", ["version", "--short"], { encoding: "utf8" });
  if (p.error || p.status !== 0) { console.log("    (skipped: no helm)"); return; }
  const chart = path.join(ROOT, "helm", "udp");
  const pinned = (...set) => {
    const r = spawnSync("helm", ["template", "udp", chart, "--namespace", "udp", ...set.flatMap(s => ["--set", s])],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    assert.strictEqual(r.status, 0, r.stderr);
    const cockpit = r.stdout.replace(/\r\n/g, "\n").split(/\n---\n/)
      .find(d => /\nkind: Deployment\n/.test(d) && /\n  name: cockpit\n/.test(d));
    assert(cockpit, "cockpit Deployment not rendered");
    if (!set.length) {
      assert(cockpit.includes(`- { name: UDP_GATEWAY_UPSTREAM, value: "${GW}" }`));
      assert(cockpit.includes(`- { name: UDP_CONNECTORS_UPSTREAM, value: "${CONN}" }`));
    }
    const m = /- \{ name: UDP_PIN_UPSTREAMS, value: "([^"]*)" \}/.exec(cockpit);
    return m ? m[1] : null;
  };
  assert.strictEqual(pinned(), "UDP_GATEWAY_UPSTREAM UDP_CONNECTORS_UPSTREAM");
  assert.strictEqual(pinned("cockpit.gatewayUpstream=gw.example.org:9080"), "UDP_CONNECTORS_UPSTREAM");
  assert.strictEqual(pinned("cockpit.connectorsUpstream=connectors.other.svc.cluster.local:1880"), "UDP_GATEWAY_UPSTREAM");
  // No connector Service then: the cockpit must start, the two routes answer 502.
  assert.strictEqual(pinned("connectors.enabled=false", "connectors.disableIngestion=true"), "UDP_GATEWAY_UPSTREAM");
  assert.strictEqual(pinned("cockpit.gatewayUpstream=gw.example.org:9080", "cockpit.connectorsUpstream=c.example.org:1880"), null);
  assert.strictEqual(pinned("cockpit.pinUpstreams=false"), null);
  // A set gateway upstream is checked at render time already, like the connector one.
  const bad = spawnSync("helm", ["template", "udp", chart, "--set-string", "cockpit.gatewayUpstream=apisix:9080; return 200 x"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.notStrictEqual(bad.status, 0, "invalid cockpit.gatewayUpstream rendered");
  assert.match(bad.stderr, /cockpit\.gatewayUpstream/);
};
