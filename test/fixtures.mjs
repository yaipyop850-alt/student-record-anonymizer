// 시험용 PDF 만들기: 가상 샘플(SAMPLE)에서 2·3줄 주소, 여러 학생 묶음 파일을 만듦
import * as mupdf from "mupdf"; import fs from "fs";
import { makeEngine, CATEGORIES } from "../src/engine.js";
export function makeFixtures(samplePath, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const fontBytes = fs.readFileSync(new URL("../assets/ko-subset.ttf", import.meta.url));
  const eng = makeEngine(mupdf, fontBytes);
  const sample = fs.readFileSync(samplePath);
  // 주소 2·3줄
  for (const mode of ["2", "3"]) {
    const doc = mupdf.Document.openDocument(sample, "application/pdf");
    const font = new mupdf.Font("KoSans", fontBytes); const fref = doc.addFont(font);
    const page = doc.loadPage(0);
    page.createAnnotation("Redact").setRect([125, 309, 560, 330]); page.applyRedactions(false, 0, 0, 0);
    const hex = (t) => [...t].map((c) => font.encodeCharacter(c.codePointAt(0)).toString(16).padStart(4, "0")).join("");
    const lines = mode === "3"
      ? [["가상광역시 가구 나로1로78번길 8 (가나동, 가나5차", 313], ["가나리젠시빌) 101동 1111호", 321.5], ["(우편번호 12345)", 330]]
      : [["가상광역시 가구 나로1로78번길 8 (가나동, 가나5차 가나리젠", 316], ["시빌아파트) 101동 1111호", 328]];
    const sz = mode === "3" ? 7.5 : 9.5;
    let c = ""; for (const [t, y] of lines) c += `BT /KoT ${sz} Tf 0 g 1 0 0 1 129 ${842 - y} Tm <${hex(t)}> Tj ET\n`;
    const po = page.getObject(); const res = po.get("Resources").resolve(); let f = res.get("Font");
    if (f.isNull()) { f = doc.newDictionary(); res.put("Font", f); } else f = f.resolve(); f.put("KoT", fref);
    const old = po.get("Contents"); const arr = doc.newArray();
    arr.push(doc.addStream("q\n", {})); if (old.isArray()) for (let i = 0; i < old.length; i++) arr.push(old.get(i)); else arr.push(old);
    arr.push(doc.addStream("\nQ\n" + c, {})); po.put("Contents", arr);
    fs.writeFileSync(`${outDir}/addr${mode}.pdf`, doc.saveToBuffer("garbage,compress").asUint8Array());
  }
  // 이름만 바꾼 사본(이름 칸에 다른 이름을 써 넣음)
  const rename = (bytes, newName) => {
    const a = eng.analyze(bytes, {});
    const catOn = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.key === "name"]));
    const catModes = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.mode]));
    return eng.redact(bytes, a, { code: newName, catOn, catModes, watermark: "", customTerms: [], teachers: [] }).bytes;
  };
  const b2 = rename(sample, "홍길동"), b3 = rename(sample, "김철수");
  // 묶음 1: 학생 3명(12+12+12쪽, 쪽번호가 학생마다 1부터)
  const merge = (list, name) => {
    const out = new mupdf.PDFDocument();
    for (const b of list) { const src = mupdf.Document.openDocument(b, "application/pdf"); for (let i = 0; i < src.countPages(); i++) out.graftPage(-1, src, i); }
    fs.writeFileSync(`${outDir}/${name}`, out.saveToBuffer("garbage,compress").asUint8Array());
  };
  merge([sample, b2, b3], "multi3.pdf");
  merge([sample], "single.pdf");
  // 스캔한 그림 PDF 흉내: 쪽을 그림으로만 바꿔 글자가 하나도 없게 함(앞 2쪽은 그림, 마지막 쪽 하나는 글자 쪽을 섞음)
  {
    const src = mupdf.Document.openDocument(sample, "application/pdf"); const out = new mupdf.PDFDocument();
    for (let i = 0; i < Math.min(3, src.countPages()); i++) {
      const pix = src.loadPage(i).toPixmap(mupdf.Matrix.scale(1.2, 1.2), mupdf.ColorSpace.DeviceRGB, false, true);
      const ref = out.addImage(new mupdf.Image(pix)); const res = out.newDictionary(); const xo = out.newDictionary(); xo.put("Im0", ref); res.put("XObject", xo);
      out.insertPage(-1, out.addPage([0, 0, 595, 842], 0, res, "q 595 0 0 842 0 0 cm /Im0 Do Q"));
    }
    fs.writeFileSync(`${outDir}/scan.pdf`, out.saveToBuffer("compress").asUint8Array());
    const mix = new mupdf.PDFDocument(); const img = mupdf.Document.openDocument(out.saveToBuffer("compress").asUint8Array(), "application/pdf");
    mix.graftPage(-1, src, 0); mix.graftPage(-1, img, 0); mix.graftPage(-1, img, 1); mix.graftPage(-1, src, 1);
    fs.writeFileSync(`${outDir}/scanmix.pdf`, mix.saveToBuffer("garbage,compress").asUint8Array());
  }
}
