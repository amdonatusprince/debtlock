// Packs what a business needs to run Debtlock into one download, so it comes from Debtlock's own website.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = join(import.meta.dirname, "..");
// Only these are ever packed. Records, keys and .env live elsewhere.
const FOLDERS = ["src", "web", "agents", "starter"];
const KINDS = /\.(m?js|json|hocon|html|css|svg|woff2|txt|md)$/;

function* filesIn(folder) {
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) yield* filesIn(path);
    else if (entry.isFile() && KINDS.test(entry.name)) yield path;
  }
}

/** One file in the plain tar format. */
function pack(name, data) {
  if (Buffer.byteLength(name) > 100) throw new Error(`${name} is too long a name to pack`);
  const head = Buffer.alloc(512);
  const write = (text, at) => head.write(text, at, "latin1");
  const octal = (n, width) => `${n.toString(8).padStart(width - 1, "0")}\0`;
  write(name, 0);
  write(octal(0o644, 8), 100);
  write(octal(0, 8), 108);
  write(octal(0, 8), 116);
  write(octal(data.length, 12), 124);
  write(octal(0, 12), 136);
  write("        ", 148);
  write("0", 156);
  write("ustar\x0000", 257);
  write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

/** site: Debtlock's own address, kept in the download so each business can link back to the guide. */
export function download(site) {
  const about = { ...JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), homepage: site };
  const parts = [["package.json", Buffer.from(`${JSON.stringify(about, null, 2)}\n`)], [".env.example", readFileSync(join(ROOT, ".env.example"))]];
  for (const folder of FOLDERS) for (const path of filesIn(folder)) parts.push([path, readFileSync(join(ROOT, path))]);
  return gzipSync(Buffer.concat([...parts.map(([name, data]) => pack(`debtlock/${name}`, data)), Buffer.alloc(1024)]));
}
