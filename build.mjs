// src/ → dist/학생부_익명화.html (라이브러리·글꼴·엔진을 모두 넣은 단일 파일)
import { build } from "esbuild";
import fs from "fs"; import zlib from "zlib";
const r = await build({ entryPoints: ["src/app.js"], bundle: true, format: "esm", platform: "browser", target: "es2022",
  external: ["node:fs", "module"], write: false, minify: false, charset: "utf8", legalComments: "inline" });
const js = r.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const wasm = zlib.gzipSync(fs.readFileSync("node_modules/mupdf/dist/mupdf-wasm.wasm"), { level: 9 }).toString("base64");
const b64 = (f) => fs.readFileSync("assets/" + f).toString("base64");
const font = fs.readFileSync("assets/ko-subset.ttf").toString("base64");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
// 사용 방법(src/guide.html)의 %%IMG:이름%%을 assets/guide/이름.webp 그림으로 바꿔 넣는다(오프라인에서도 보이도록 파일 안에 포함)
const guide = fs.readFileSync("src/guide.html", "utf8")
  .replace(/%%IMG:([\w-]+)%%/g, (_, n) => "data:image/webp;base64," + fs.readFileSync(`assets/guide/${n}.webp`).toString("base64"));
const html = fs.readFileSync("src/template.html", "utf8")
  .replace("%%GUIDE%%", () => guide)
  .replace("%%VERSION%%", pkg.version).replace("%%RELEASED%%", pkg.released)
  .replace("%%PRETENDARD_R%%", () => b64("Pretendard-Regular.subset.woff2")).replace("%%PRETENDARD_B%%", () => b64("Pretendard-Bold.subset.woff2"))
  .replace("%%FONT%%", () => font).replace("%%WASM%%", () => wasm).replace("%%APP%%", () => js);
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/학생부_익명화.html", html);
// 웹 게시용: 같은 파일을 index.html로, 허브가 읽는 version.json과 함께 저장소 루트에 둔다
fs.writeFileSync("index.html", html);
fs.writeFileSync("version.json", JSON.stringify({ v: pkg.version, d: pkg.released }) + "\n");
console.log(`dist/학생부_익명화.html  ${(html.length / 1e6).toFixed(2)} MB`);
