set +e
# Run inside app container: timings only, never print secrets.
docker exec fanlink-app-1 node <<'JS'
const { spawnSync } = require("child_process");
const { existsSync } = require("fs");

function which() {
  for (const c of ["curl", "/usr/bin/curl"]) {
    const r = spawnSync(c, ["-V"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  return null;
}

const env = process.env;
const hostRaw = (env.FANLINK_PROXY_HOST || "").trim();
const portsRaw = (env.FANLINK_PROXY_PORTS || "").trim();
const user = env.DECODO_PROXY_USER || "";
const pass = env.DECODO_PROXY_PASS || "";
if (!hostRaw || !portsRaw || !user || !pass) {
  console.log("faltan vars de proxy (nombres comprobados, valores no)");
  process.exit(1);
}
const hostUrl = new URL(hostRaw.includes("://") ? hostRaw : "http://" + hostRaw);
const host = hostUrl.hostname;
const scheme = hostUrl.protocol.replace(":","");
let ports = [];
for (const part of portsRaw.split(/[,\s]+/)) {
  if (!part) continue;
  const m = /^([0-9]{1,5})-([0-9]{1,5})$/.exec(part);
  if (m) {
    for (let p = +m[1]; p <= +m[2]; p++) ports.push(p);
  } else if (/^[0-9]{1,5}$/.test(part)) ports.push(+part);
}
if (!ports.length) { console.log("no hay puertos parseables"); process.exit(1); }
// Use the first port of the existing pool (already in production use).
const port = ports[0];
const curl = which();
console.log(JSON.stringify({
  curl: curl || "missing",
  scheme,
  nports: ports.length,
  // no host, no port, no user
}));
if (!curl) process.exit(2);

function run(args) {
  const r = spawnSync(curl, args, {
    encoding: "utf8",
    env: { ...process.env, ALL_PROXY: "", HTTPS_PROXY: "", HTTP_PROXY: "", http_proxy: "", https_proxy: "", all_proxy: "" },
  });
  // Scrub possible leaked proxy/user from stderr
  const scrub = (s) => (s || "").replace(/[^\s]{0,80}:(?:\/\/)?[^\s]+/g, "<redacted>").replace(user, "<user>").replace(pass, "<pass>").slice(0, 200);
  return { status: r.status, stdout: (r.stdout || "").trim(), stderr: scrub(r.stderr) };
}

const fmt = "http=%{http_code} namelookup=%{time_namelookup} connect=%{time_connect} appconnect=%{time_appconnect} pretransfer=%{time_pretransfer} starttransfer=%{time_starttransfer} total=%{time_total} size=%{size_download}\\n";
const target = "https://onlyfans.com/";
const common = ["-sS", "-o", "/dev/null", "-w", fmt, "--max-time", "25", "--http1.1", "--location", target];

function series(label, extra, n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const r = run([...extra, ...common]);
    console.log(`${label} #${i+1} ${r.stdout || "FAIL"} err=${r.stderr || "-"}`);
    const m = /connect=([0-9.]+).*appconnect=([0-9.]+).*starttransfer=([0-9.]+).*total=([0-9.]+)/.exec(r.stdout || "");
    if (m) rows.push({ connect:+m[1], app:+m[2], ttfb:+m[3], total:+m[4] });
  }
  if (rows.length) {
    const med = (k) => {
      const v = rows.map(x => x[k]).sort((a,b)=>a-b);
      return v[Math.floor(v.length/2)];
    };
    console.log(`${label} mediana_s connect=${med("connect").toFixed(3)} appconnect=${med("app").toFixed(3)} starttransfer=${med("ttfb").toFixed(3)} total=${med("total").toFixed(3)} n=${rows.length}`);
  }
}

series("DIRECTO", [], 5);
series("PROXY", ["--proxy", `${scheme}://${host}:${port}`, "--proxy-user", `${user}:${pass}`], 5);
JS
