// src/ → dist/학생부_익명화.html (라이브러리·글꼴·엔진을 모두 넣은 단일 파일)
import { build } from "esbuild";
import fs from "fs"; import zlib from "zlib";
const r = await build({ entryPoints: ["src/app.js"], bundle: true, format: "esm", platform: "browser", target: "es2022",
  external: ["node:fs", "module"], write: false, minify: false, charset: "utf8", legalComments: "inline" });
const js = r.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const wasm = zlib.gzipSync(fs.readFileSync("node_modules/mupdf/dist/mupdf-wasm.wasm"), { level: 9 }).toString("base64");
const font = fs.readFileSync("assets/ko-subset.ttf").toString("base64");
const html = fs.readFileSync("src/template.html", "utf8")
  .replace("%%FONT%%", () => font).replace("%%WASM%%", () => wasm).replace("%%APP%%", () => js);
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/학생부_익명화.html", html);
console.log(`dist/학생부_익명화.html  ${(html.length / 1e6).toFixed(2)} MB`);
