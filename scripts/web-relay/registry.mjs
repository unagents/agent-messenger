// 隔離 relay 用の loopback 疑似 npm registry。@unagents/* は <tgz dir> の *.tgz だけから返し、他の package は npmjs へ読み取り中継する。
// usage: node registry.mjs <port> <tgz dir>
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const PORT = Number(process.argv[2]);
const TGZ = process.argv[3] ? resolve(process.argv[3]) : "";
if (!PORT || !TGZ) {
  console.error("usage: registry.mjs <port> <tgz dir>");
  process.exit(2);
}
const regUrl = `http://127.0.0.1:${PORT}/`;
const local = new Map();
for (const file of readdirSync(TGZ).filter((f) => f.endsWith(".tgz"))) {
  const path = join(TGZ, file);
  const tgz = readFileSync(path);
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", path, "package/package.json"], { encoding: "utf8" }));
  local.set(manifest.name, {
    version: manifest.version,
    file,
    tgz,
    manifest,
    integrity: "sha512-" + createHash("sha512").update(tgz).digest("base64"),
    shasum: createHash("sha1").update(tgz).digest("hex"),
  });
}
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
    if (req.method !== "GET") return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
    if (path === "/-/ping") return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
    const t = /^\/-\/tarball\/(.+)\/([^/]+\.tgz)$/.exec(path);
    if (t) {
      const p = local.get(t[1]);
      if (!p || p.file !== t[2]) return void res.writeHead(404).end();
      console.error(`tarball ${t[1]}@${p.version}`);
      return void res.writeHead(200, { "content-type": "application/octet-stream", "content-length": p.tgz.length }).end(p.tgz);
    }
    const name = path.replace(/^\//, "");
    const p = local.get(name);
    if (p) {
      console.error(`packument ${name}`);
      const body = {
        name,
        "dist-tags": { latest: p.version },
        versions: { [p.version]: { ...p.manifest, dist: { tarball: `${regUrl}-/tarball/${encodeURIComponent(name)}/${p.file}`, integrity: p.integrity, shasum: p.shasum } } },
      };
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    }
    if (name.startsWith("@unagents/")) {
      console.error(`404 ${name}`);
      return void res.writeHead(404, { "content-type": "application/json" }).end('{"error":"not found"}');
    }
    const up = await fetch("https://registry.npmjs.org" + (req.url ?? "/"), { headers: { accept: String(req.headers.accept ?? "application/json") }, signal: AbortSignal.timeout(30000) });
    const buf = Buffer.from(await up.arrayBuffer());
    console.error(`relay ${name} ${up.status}`);
    res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" }).end(buf);
  } catch (e) {
    res.writeHead(502).end(String(e));
  }
});
server.listen(PORT, "127.0.0.1", () => console.error(`registry: ${regUrl} serving ${[...local.keys()].join(", ")}`));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
