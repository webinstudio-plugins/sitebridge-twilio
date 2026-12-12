import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../public/", import.meta.url));
const dest = fileURLToPath(new URL("../docs/", import.meta.url));
const check = process.argv.includes("--check");
const files = dir => fs.readdirSync(dir, {recursive:true, withFileTypes:true}).filter(d=>d.isFile())
  .map(d=>path.relative(dir,path.join(d.parentPath,d.name))).sort();
const sourceFiles = files(source);
for (const file of sourceFiles) {
  if (!/^(?:fonts[\\/][\w-]+\.(?:woff2|txt)|[\w-]+\.(?:html|css|js|mjs|svg))$/.test(file)) throw new Error("Unexpected public file: "+file);
  const src = path.join(source,file), out = path.join(dest,file);
  if (!check) {
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.copyFileSync(src,out);
  }
  if (!fs.readFileSync(src).equals(fs.readFileSync(out))) throw new Error("Mirror mismatch: "+file);
}
if (JSON.stringify(sourceFiles)!==JSON.stringify(files(dest))) throw new Error("Unexpected files under docs/");
console.log(`Verified ${sourceFiles.length} byte-identical files in public/ and docs/.`);
