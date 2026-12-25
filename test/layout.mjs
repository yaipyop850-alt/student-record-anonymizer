// 표 배치가 달라도 주소·담임 성명·반·번호를 빠뜨리지 않는지 확인. 가상 학생으로 PDF를 직접 만들어 쓰므로 샘플을 지정하지 않아도 됨
// 사용법: npm run test:layout   (크롬 위치는 CHROME으로 지정)
import * as mupdf from "mupdf"; import fs from "fs";
import { chromium } from "playwright-core";
import { makeEngine, CATEGORIES } from "../src/engine.js";
const eng = makeEngine(mupdf, fs.readFileSync("assets/ko-subset.ttf"));
let fail = 0; const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) fail++; };
const st = { code: "XAQ7K2", catOn: Object.fromEntries(CATEGORIES.map((c) => [c.key, c.on])), catModes: Object.fromEntries(CATEGORIES.map((c) => [c.key, c.mode])), watermark: "", customTerms: [], teachers: [] };
const html = (o) => `<meta charset=utf8><style>body{font:12px "WenQuanYi Zen Hei"}h1{font-size:17px;text-align:center}h2{font-size:13px}table{border-collapse:collapse;width:100%}td,th{${o.border===0?'':'border:1px solid #000;'}padding:4px 10px;text-align:${o.align||'left'}}.l{width:${o.lab||90}px;${o.shade?'background:#ddd;':''}}.v{text-align:left}</style>
<h1>학교생활세부사항기록부(학교생활기록부Ⅱ)</h1><table><tr><th>학년</th><th>학과</th><th>반</th><th>번호</th><th>담임성명</th></tr><tr><td>1</td><td></td><td>2</td><td>17</td><td>박다솜</td></tr><tr><td>2</td><td></td><td>3</td><td>18</td><td>최보람</td></tr></table>
<h2>1. 인적·학적사항</h2><table><tr><td class=l>학생정보</td><td class=v>성명 : 한누리 &nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 성별 : 여 &nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 주민등록번호 : 090101-4123456</td></tr><tr><td class=l>${o.nocolon?'주소':'주소 :'}</td><td class=v>가상광역시 가온구 해마루로 12 (해마루동, 가온아파트)${o.two?'<br>':' '}101동 1111호</td></tr><tr><td class=l>학적사항</td><td class=v>2025년 03월 02일 &nbsp;&nbsp;&nbsp;&nbsp; 가온들고등학교 &nbsp;제1학년 입학</td></tr></table>
<h2>6. 창의적 체험활동상황</h2><p>교실 화분 관리를 맡아 요일별 물 주기 표를 만듦. 지역 하천의 주소지별 오염도를 조사함.</p><p>수질 자료를 모아 표로 정리하고 친구들에게 설명함.</p>`;
const LAYOUTS = {
  왼쪽정렬_넓은라벨:{},
  가운데정렬_좁은라벨:{align:'center',lab:80},
  넓은라벨_두줄주소:{two:1,lab:160},
  칸배경:{shade:1,lab:140},
  칸배경_두줄:{shade:1,two:1,align:'center',lab:80},
  쌍점없음:{nocolon:1},
  쌍점없음_칸배경_두줄:{nocolon:1,shade:1,two:1,lab:150},
  선없음:{border:0},
  선없음_두줄:{border:0,two:1,align:'center',lab:80}};
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined }), page = await browser.newPage();
for (const [name, o] of Object.entries(LAYOUTS)) {
  console.log(name.replaceAll("_", " "));
  await page.setContent(html(o));
  const bytes = await page.pdf({ format: "A4", margin: { top: "40px", bottom: "40px", left: "40px", right: "40px" } }), a = eng.analyze(bytes, {});
  const v = eng.verify(eng.redact(bytes, a, st).bytes, a, st), flat = v.text.replace(/\s+/g, "");
  const left = ["한누리", "가상광역시", "해마루", "1111호", "박다솜", "다솜", "박", "최보람", "보람", "090101", "가온들"].filter((t) => flat.includes(t));
  ok(!left.length, "개인정보가 남지 않음" + (left.length ? ": " + left.join(", ") : ""));
  ok(a.items.filter((i) => i.cat === "classno").map((i) => i.text).join() === "2,17,3,18", "반·번호를 모두 찾음");
  ok(["화분", "주소지별오염도를조사함", "수질자료를모아", "학적사항", "학생정보"].every((t) => flat.includes(t)), "지우지 않을 글은 그대로 남음");
  ok(v.ok, "재검사 통과" + (v.ok ? "" : ": " + v.residual.map((r) => r.why + " " + r.match).join(" / ")));
  // 처음부터 못 찾은 상황을 만들어도 재검사가 잡아야 함
  const miss = { ...a, items: a.items.filter((i) => i.cat !== "address" && i.cat !== "ssn") };
  const w = eng.verify(eng.redact(bytes, miss, st).bytes, miss, st);
  ok(!w.ok && ["address", "ssn"].every((c) => w.residual.some((r) => r.cat === c)), "주소·주민등록번호를 못 찾은 경우 재검사가 통과시키지 않음");
  // 교사가 일부러 남긴 항목은 경고하지 않음
  const keep = { ...st, catOn: { ...st.catOn, address: false } };
  ok(eng.verify(eng.redact(bytes, a, keep).bytes, a, keep).ok, "주소를 지우지 않기로 하면 경고하지 않음");
}
await browser.close();
console.log(fail ? `실패 ${fail}건` : "모두 통과"); process.exit(fail ? 1 : 0);
