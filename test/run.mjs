// 사용법: SAMPLE=가상샘플.pdf npm test   (실제 학생 PDF는 쓰지 마세요)
import * as mupdf from "mupdf"; import fs from "fs";
import { makeEngine, CATEGORIES, randomCode } from "../src/engine.js";
import { makeFixtures } from "./fixtures.mjs";
const SAMPLE = process.env.SAMPLE; if (!SAMPLE) { console.error("SAMPLE=가상 샘플 PDF 경로를 지정하세요"); process.exit(2); }
const OUT = "test/out"; makeFixtures(SAMPLE, OUT);
const eng = makeEngine(mupdf, fs.readFileSync("assets/ko-subset.ttf"));
let fail = 0; const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) fail++; };
const run = (bytes, opts = {}) => {
  const a = eng.analyze(bytes, opts);
  const catOn = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.on])), catModes = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.mode]));
  const code = randomCode(); const st = { code, catOn, catModes, watermark: "익명화 · " + code, customTerms: [], teachers: [] };
  const out = eng.redact(bytes, a, st); return { a, v: eng.verify(out.bytes, a, st), out: out.bytes };
};
for (const f of ["single", "addr2", "addr3"]) {
  console.log(f);
  const { a, v } = run(fs.readFileSync(`${OUT}/${f}.pdf`));
  const flat = v.text.replace(/\s+/g, "");
  ok(v.ok, "재검사 통과");
  ok(!["나로1로", "1111호", "12345", "아무개", "123456"].some((t) => flat.includes(t)), "주소·성명·주민번호가 남지 않음");
  ok(a.items.filter((i) => i.cat === "address").length === ({ single: 1, addr2: 2, addr3: 3 })[f], "주소 줄 수만큼 탐지");
}
for (const f of ["addr2"]) { console.log(f + " (표 선 없이)"); ok(run(fs.readFileSync(`${OUT}/${f}.pdf`), { noVectors: true }).v.ok, "재검사 통과"); }
console.log("multi3 (학생 3명 묶음)");
const mb = fs.readFileSync(`${OUT}/multi3.pdf`);
const parts = eng.splitStudents(mb);
ok(parts.length === 3, `학생 ${parts.length}명으로 나뉨: ${parts.map((p) => `${p.from + 1}-${p.to + 1}쪽`).join(", ")}`);
const names = [];
for (const p of parts) {
  const sub = eng.extractPages(mb, p.from, p.to);
  const { a, v } = run(sub); names.push(a.info.name);
  ok(v.ok && !a.warnings.length && p.warn.length === 0, `${p.from + 1}-${p.to + 1}쪽: 경고 없음, 재검사 통과`);
}
ok(names.join(",") === "아무개,홍길동,김철수", "학생별 이름을 따로 인식: " + names.join(","));
ok(eng.splitStudents(fs.readFileSync(`${OUT}/single.pdf`)).length === 1, "1명짜리 파일은 나누지 않음");
console.log(fail ? `실패 ${fail}건` : "모두 통과"); process.exit(fail ? 1 : 0);
