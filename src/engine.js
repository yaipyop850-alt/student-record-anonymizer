// 학생부 PDF 익명화 엔진 (MuPDF 기반, 브라우저·Node 공용)
// 모든 처리는 메모리 안에서만 이뤄지며 네트워크를 사용하지 않습니다.

var CATEGORIES = [
  { key: "name", label: "학생 성명", modes: ["code", "blank", "circle"], mode: "code", on: true },
  { key: "ssn", label: "주민등록번호", modes: ["blank", "circle"], mode: "blank", on: true },
  { key: "address", label: "주소", modes: ["blank", "circle"], mode: "blank", on: true },
  { key: "classno", label: "반·번호", modes: ["blank", "circle"], mode: "blank", on: true },
  { key: "school", label: "본교 학교명(약칭 포함)", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "otherschool", label: "출신·전적 학교명", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "teacher", label: "교사·출력자 성명", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "schooldate", label: "학적사항 날짜", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "printinfo", label: "출력 정보(출력일시·IP·출력자)", modes: ["blank", "circle"], mode: "blank", on: true },
  { key: "docno", label: "발급·확인·졸업대장 번호", modes: ["blank", "circle"], mode: "blank", on: true },
  { key: "award", label: "수상 수여기관", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "volunteer", label: "봉사 장소·주관기관", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "custom", label: "등록 단어·직접 지정 영역", modes: ["blank", "circle"], mode: "circle", on: true },
  { key: "suspect", label: "지명·기관 의심 단어(자동)", modes: ["blank", "circle"], mode: "circle", on: false },
  { key: "givenname", label: "본문 속 이름(성 제외)", modes: ["blank", "circle"], mode: "circle", on: false },
  { key: "gender", label: "성별", modes: ["blank", "circle"], mode: "blank", on: false },
  { key: "image", label: "사진·직인 등 이미지", modes: ["remove"], mode: "remove", on: true }
];
var CAT = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));
var PRIORITY = [
  "name",
  "ssn",
  "address",
  "classno",
  "printinfo",
  "docno",
  "teacher",
  "school",
  "otherschool",
  "award",
  "volunteer",
  "schooldate",
  "custom",
  "suspect",
  "givenname",
  "gender"
];
var CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function randomCode(len = 5, used = /* @__PURE__ */ new Set()) {
  for (; ; ) {
    const buf = new Uint32Array(len);
    crypto.getRandomValues(buf);
    let s = "";
    for (const v of buf) s += CODE_ALPHABET[v % CODE_ALPHABET.length];
    if (!used.has(s)) {
      used.add(s);
      return s;
    }
  }
}
var esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// '주소 :' 라벨. 쌍점이 없는 양식은 칸에 '주소'만 있을 때만 라벨로 봄
const ADDRESS_LABEL = /주\s*소\s*:|(?<=^|\t)\s*주\s*소\s*(?=\t|$)/dg;
function makeEngine(mupdf, fontBytes2) {
  let uid = 0;
  function readPage(page) {
    const chars = [], images = [];
    const st = page.toStructuredText("preserve-whitespace,preserve-images");
    st.walk({
      onChar(c, origin, font, size, q) {
        const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
        chars.push({ c, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), oy: origin[1], size });
      },
      onImageBlock(bbox) {
        images.push([bbox[0], bbox[1], bbox[2], bbox[3]]);
      }
    });
    st.destroy?.();
    chars.sort((a, b) => a.oy - b.oy);
    const rows = [];
    for (const ch of chars) {
      let r = rows.length ? rows[rows.length - 1] : null;
      if (!r || Math.abs(r.oy - ch.oy) > 2) {
        r = { oy: ch.oy, chars: [] };
        rows.push(r);
      }
      r.chars.push(ch);
    }
    for (const r of rows) {
      r.chars.sort((a, b) => a.x0 - b.x0);
      let s = "", map = [], prev = null, spaceRun = 0;
      for (const ch of r.chars) {
        if (prev) {
          const gap = ch.x0 - prev.x1;
          if (gap > 6) {
            s += "	";
            map.push(null);
          } else if (gap > 1.5 && ch.c !== " " && prev.c !== " ") {
            s += " ";
            map.push(null);
          }
        }
        if (ch.c === " ") {
          spaceRun++;
        } else spaceRun = 0;
        if (spaceRun === 3) {
          s += "	";
          map.push(null);
        }
        s += ch.c;
        map.push(ch);
        prev = ch;
      }
      r.text = s;
      r.map = map;
      r.y0 = Math.min(...r.chars.map((c) => c.y0));
      r.y1 = Math.max(...r.chars.map((c) => c.y1));
      r.x0 = r.chars[0].x0;
    }
    return { rows, images };
  }
  // 표의 칸·선(벡터) 위치. 칸 배경 사각형과 선을 모두 모음
  function readVectors(page) {
    const v = [];
    try {
      const st = page.toStructuredText("vectors");
      st.walk({ onVector(b) { v.push([b[0], b[1], b[2], b[3]]); } });
      st.destroy?.();
    } catch (e) { /* 벡터를 못 읽으면 글자 배치로만 판단 */ }
    return v;
  }
  function spanRect(row, a, b) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, size = 0, n = 0;
    for (let i2 = a; i2 < b; i2++) {
      const ch = row.map[i2];
      if (!ch || ch.c.trim() === "") continue;
      x0 = Math.min(x0, ch.x0);
      x1 = Math.max(x1, ch.x1);
      y0 = Math.min(y0, ch.y0);
      y1 = Math.max(y1, ch.y1);
      size += ch.size;
      n++;
    }
    return n ? { rect: [x0, y0, x1, y1], size: size / n } : null;
  }
  // 라벨 칸 → 오른쪽 값 칸을 찾음. ① 칸 배경 사각형 ② 칸 선 ③ 글자 배치 순으로 시도
  function addressRegion(pg, labRow, lab) {
    const cx = (lab[0] + lab[2]) / 2, cy = (lab[1] + lab[3]) / 2;
    const vecs = pg.vecs || [];
    const boxes = vecs.filter((v) => v[2] - v[0] > 8 && v[3] - v[1] > 8 && v[2] - v[0] < pg.width * 0.98);
    const area = (v) => (v[2] - v[0]) * (v[3] - v[1]);
    const labCell = boxes.filter((v) => v[0] - 1 <= lab[0] && v[2] + 1 >= lab[2] && v[1] - 1 <= lab[1] && v[3] + 1 >= lab[3]).sort((p, q) => area(p) - area(q))[0];
    const charsRight = (reg) => pg.rows.some((row) => row.chars.some((ch) => ch.c.trim() && ch.x0 > lab[2] + 1 && (ch.x0 + ch.x1) / 2 < reg[2] && (ch.y0 + ch.y1) / 2 > reg[1] && (ch.y0 + ch.y1) / 2 < reg[3]));
    if (labCell) {
      // 라벨과 값이 한 칸에 같이 있는 양식
      const same = [lab[2] + 0.5, labCell[1], labCell[2], labCell[3]];
      if (charsRight(same)) return same;
      // 라벨 칸 오른쪽에 붙은 값 칸
      const right = boxes.filter((v) => Math.abs(v[0] - labCell[2]) < 2 && v[1] - 1 <= cy && v[3] + 1 >= cy).sort((p, q) => area(p) - area(q))[0];
      if (right) return [right[0], right[1], right[2], right[3]];
    }
    // 칸 선으로 위·아래·오른쪽 경계를 찾음
    const H = vecs.filter((v) => v[3] - v[1] < 2.5 && v[2] - v[0] > 20 && v[0] <= cx + 1 && v[2] >= lab[2]);
    const V = vecs.filter((v) => v[2] - v[0] < 2.5 && v[3] - v[1] > 6 && v[1] <= cy && v[3] >= cy);
    const top = Math.max(...H.map((v) => (v[1] + v[3]) / 2).filter((y) => y < lab[1] + 1));
    const bot = Math.min(...H.map((v) => (v[1] + v[3]) / 2).filter((y) => y > lab[3] - 1));
    if (isFinite(top) && isFinite(bot) && bot - top < 80) {
      // 라벨 칸이 넓으면 가장 가까운 세로선이 라벨 칸 자신의 오른쪽 선이므로, 글자가 들어 있는 칸이 나올 때까지 오른쪽으로 넓힘
      const rights = V.map((v) => (v[0] + v[2]) / 2).filter((x) => x > lab[2] + 20).sort((p, q) => p - q);
      const rgt = rights.find((x) => charsRight([lab[2] + 0.5, top, x, bot])) ?? pg.width;
      return [lab[2] + 0.5, top, rgt, bot];
    }
    // 선이 없는 PDF: 라벨 줄 기준 위·아래 한 줄 반까지, 다른 라벨이 나오기 전까지
    const lh = Math.max(lab[3] - lab[1], 8);
    let y0 = labRow.y0 - lh * 1.5, y1 = labRow.y1 + lh * 1.5;
    for (const row of pg.rows) {
      if (row === labRow) continue;
      const left = row.chars.filter((ch) => ch.c.trim() && ch.x1 < lab[2] + 2).map((ch) => ch.c).join("");
      if (!left) continue;   // 라벨 열에 글자가 없으면 값의 이어지는 줄로 봄
      if (row.oy < labRow.oy) y0 = Math.max(y0, row.y1); else y1 = Math.min(y1, row.y0);
    }
    return [lab[2] + 0.5, y0, pg.width - 20, y1];
  }
  // ---------- 한 파일에 여러 학생이 있는지 확인하고 학생별 쪽 범위를 돌려줌 ----------
  // 판단 근거(쪽마다): ① 표지 제목 ② 꼬리말 쪽번호가 1로 돌아옴 ③ 꼬리말의 번호·성명이 바뀜
  function splitStudents(bytes) {
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const n = doc.countPages();
    const info = [];
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      const b = page.getBounds(), H = b[3] - b[1];
      const { rows } = readPage(page);
      const title = rows.some((r) => r.y1 < H * 0.3 && /학교생활세부사항기록부|학교생활기록부\(?I{1,2}\)?$/.test(r.text.replace(/\s/g, "")));
      let k = null, N = null, key = null, num = null, name = null;
      for (const r of rows) {
        if (r.y0 < H * 0.88) continue;
        const pm = r.text.match(/(?<![\d.:])(\d{1,3})\s*\t?\s*\/\s*\t?\s*(\d{1,3})(?![\d.:])/);
        if (pm && k === null && +pm[1] >= 1 && +pm[1] <= +pm[2]) { k = +pm[1]; N = +pm[2]; }
        const nm = r.text.match(/번\s*호\s*\t?\s*(\d{1,3})/); if (nm) num = nm[1];
        const sm = r.text.match(/성\s*명\s*\t?\s*([가-힣]{2,5})/); if (sm) name = sm[1];
      }
      if (num || name) key = `${num || ""}|${name || ""}`;
      info.push({ title, k, N, key, num, name });
    }
    doc.destroy?.();
    const starts = [0];
    for (let i = 1; i < n; i++) {
      const c = info[i], p = info[i - 1];
      const reset = c.k === 1 && p.k !== null;
      const changed = c.key && p.key && c.key !== p.key;
      if (c.title || reset || changed) starts.push(i);
    }
    const parts = starts.map((s, j) => {
      const e = (starts[j + 1] ?? n) - 1;
      const f = info[s];
      const warn = [];
      if (f.N && f.N !== e - s + 1) warn.push(`꼬리말에는 ${f.N}쪽으로 되어 있는데 ${e - s + 1}쪽으로 나뉘었습니다. 경계를 확인하세요.`);
      return { from: s, to: e, num: f.num, warn };
    });
    return parts;
  }
  function extractPages(bytes, from, to) {
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const pages = []; for (let i = from; i <= to; i++) pages.push(i);
    doc.rearrangePages(pages);
    const out = doc.saveToBuffer("garbage=deduplicate,compress").asUint8Array().slice();
    doc.destroy?.();
    return out;
  }
  function analyze(bytes, opts = {}) {
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const nPages = doc.countPages();
    const pages = [];
    for (let i2 = 0; i2 < nPages; i2++) {
      const page = doc.loadPage(i2);
      const b = page.getBounds();
      const { rows, images } = readPage(page);
      pages.push({ index: i2, width: b[2] - b[0], height: b[3] - b[1], rows, images, vecs: opts.noVectors ? [] : readVectors(page) });
    }
    doc.destroy?.();
    const items = [];
    const warnings = [];
    const info = {
      name: "",
      schools: [],
      currentSchool: "",
      otherSchools: [],
      teachers: [],
      grade: null,
      cls: null,
      num: null,
      entryYear: null,
      schoolYear: null,
      scale: null,
      gradeRows: [],
      careers: [],
      printYear: null
    };
    const add = (cat, p, row, a, b, extra = {}) => {
      const sr = spanRect(row, a, b);
      if (!sr) return;
      const text = row.text.slice(a, b).replace(/\s+/g, " ").trim();
      if (!text) return;
      items.push({ id: "i" + ++uid, cat, page: p, rect: sr.rect, size: sr.size, text, on: true, ...extra });
    };
    const eachRow = (fn) => pages.forEach((pg) => pg.rows.forEach((r) => fn(r, pg)));
    const matchAll = (re, fn) => eachRow((r, pg) => {
      for (const m of r.text.matchAll(re)) fn(m, r, pg);
    });
    matchAll(/성\s*명\s*:\s*\t?\s*([가-힣]{2,5})/dg, (m, r, pg) => {
      if (!info.name) info.name = m[1];
      else if (info.name !== m[1]) warnings.push(`서로 다른 성명이 발견되었습니다(${info.name}, ${m[1]}). 한 파일에 여러 학생이 들어 있는지 확인하세요.`);
    });
    let titleCount = 0;
    eachRow((r) => {
      if (/학교생활세부사항기록부/.test(r.text.replace(/\s/g, ""))) titleCount++;
    });
    if (titleCount > 1) warnings.push(`학생부 표지 제목이 ${titleCount}번 나옵니다. 한 파일에 여러 학생이 들어 있을 수 있습니다.`);
    if (!info.name) warnings.push("학생 성명을 찾지 못했습니다. 검토 화면에서 이름 칸을 직접 지정해 주세요.");
    matchAll(/\d{6}\s*-\s*[\d*]{7}/dg, (m, r, pg) => add("ssn", pg.index, r, m.index, m.index + m[0].length));
    matchAll(/성\s*별\s*:?\s*\t?\s*(남|여)(?![가-힣])/dg, (m, r, pg) => add("gender", pg.index, r, m.indices[1][0], m.indices[1][1]));
    // 주소: '주소 :' 라벨을 찾은 뒤, 라벨 오른쪽 '값 칸' 안의 글자를 줄 수와 상관없이 모두 지움
    matchAll(ADDRESS_LABEL, (m, r, pg) => {
      const lab = spanRect(r, m.index, m.index + m[0].length);
      if (!lab) return;
      const region = addressRegion(pg, r, lab.rect);
      let first = true, found = 0;
      for (const row of pg.rows) {
        let a = -1, b = -1;
        row.map.forEach((ch, i2) => {
          if (!ch || !ch.c.trim()) return;
          const cx = (ch.x0 + ch.x1) / 2, cy = (ch.y0 + ch.y1) / 2;
          if (cx > region[0] && cx < region[2] && cy > region[1] && cy < region[3]) { if (a < 0) a = i2; b = i2 + 1; }
        });
        if (a < 0) continue;
        add("address", pg.index, row, a, b, first ? {} : { cont: true, note: "주소 이어지는 줄" });
        first = false; found++;
      }
      if (found > 1) info.addressLines = Math.max(info.addressLines || 0, found);
    });
    const schoolSet = /* @__PURE__ */ new Map();
    matchAll(/(\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일)\s*\t?\s*([가-힣A-Za-z0-9]+?\s?(?:고등학교|중학교|학교))\s*\t?\s*제\s*(\d)\s*학년\s*([가-힣]+)/dg, (m, r, pg) => {
      add("schooldate", pg.index, r, m.indices[1][0], m.indices[1][1]);
      const sname = m[2].replace(/\s/g, "");
      const ev = m[4];
      const y = +m[1].match(/\d{4}/)[0];
      schoolSet.set(sname, { name: sname, ev, year: y });
      if (/입학/.test(ev) && /고등학교/.test(sname)) info.entryYear = info.entryYear ?? y;
    });
    const highs = [...schoolSet.values()].filter((s) => /고등학교/.test(s.name) && /입학|전입|편입|재입학/.test(s.ev));
    info.currentSchool = highs.length ? highs[highs.length - 1].name : "";
    matchAll(/([가-힣]{1,15}고등학교)\s*\t?\s*\d{4}\s*년/dg, (m) => {
      if (!info.currentSchool) info.currentSchool = m[1].replace(/\s/g, "");
    });
    matchAll(/[^\t]*\/\s*(\d{4})\.\d{2}\.\d{2}\s+\d{2}:\d{2}\s*\/\s*[\d.*]+\s*\/\s*([^\t\s/]+)/dg, (m, r, pg) => {
      add("printinfo", pg.index, r, m.index, m.index + m[0].length);
      if (!info.teachers.includes(m[2])) info.teachers.push(m[2]);
      info.printYear = info.printYear ?? +m[1];
    });
    for (const s of schoolSet.values()) if (s.name !== info.currentSchool) info.otherSchools.push(s.name);
    info.schools = [info.currentSchool, ...info.otherSchools].filter(Boolean);
    eachRow((r, pg) => {
      if (!/담임\s*성명/.test(r.text)) return;
      const colOf = (re) => {
        const m = r.text.match(re);
        if (!m) return null;
        const sr = spanRect(r, m.index, m.index + m[0].length);
        return sr && sr.rect;
      };
      const cBan = colOf(/(?<=^|\t)반(?=\t|$)/), cNo = colOf(/번호/), cT = colOf(/담임\s*성명/);
      // 머리글이 들어 있는 칸의 왼쪽·오른쪽 선. 값이 칸 안에서 왼쪽이나 가운데로 치우쳐도 찾을 수 있게 함
      const cellOf = (col) => {
        const cy = (col[1] + col[3]) / 2;
        const xs = pg.vecs.filter((v) => v[2] - v[0] < 2.5 && v[3] - v[1] > 6 && v[1] <= cy && v[3] >= cy).map((v) => (v[0] + v[2]) / 2);
        const L = Math.max(...xs.filter((x) => x <= col[0] + 1)), R = Math.min(...xs.filter((x) => x >= col[2] - 1));
        return isFinite(L) && isFinite(R) && R - L < 260 ? [L, R] : null;
      };
      const below = pg.rows.filter((x3) => x3.y0 > r.y1 && x3.y0 < r.y1 + 140 && /^\s*[1-6](\t|$)/.test(x3.text));
      for (const dr of below) {
        const pick = (col, pad) => {
          if (!col) return null;
          const within = ([cx0, cx1]) => {
            let a = -1, b = -1;
            dr.map.forEach((ch, i2) => {
              if (ch && ch.c.trim() && (ch.x0 + ch.x1) / 2 >= cx0 && (ch.x0 + ch.x1) / 2 <= cx1) {
                if (a < 0) a = i2;
                b = i2 + 1;
              }
            });
            if (a < 0) return null;
            // 경계에 걸린 이름이 '박다솜' → '다솜'처럼 잘리지 않게 같은 덩어리(탭 사이) 끝까지 넓힘
            while (a > 0 && dr.text[a - 1] !== "\t") a--;
            while (b < dr.text.length && dr.text[b] !== "\t") b++;
            return [a, b];
          };
          const cell = cellOf(col);
          return (cell && within(cell)) || within([col[0] - pad, col[2] + pad]);
        };
        const g = +dr.text.trim()[0];
        const pb = pick(cBan, 18), pn = pick(cNo, 18), pt = pick(cT, 40);
        if (pb) add("classno", pg.index, dr, ...pb);
        if (pn) add("classno", pg.index, dr, ...pn);
        if (pt) {
          const t = dr.text.slice(...pt).trim();
          if (t && !info.teachers.includes(t)) info.teachers.push(t);
        }
        info.grade = g;
        info.cls = pb ? +dr.text.slice(...pb).trim() || null : info.cls;
        info.num = pn ? +dr.text.slice(...pn).trim() || null : info.num;
      }
    });
    matchAll(/반\s*\t?\s*(\d{1,2})\s*\t\s*번호\s*\t?\s*(\d{1,3})/dg, (m, r, pg) => {
      add("classno", pg.index, r, m.indices[1][0], m.indices[1][1]);
      add("classno", pg.index, r, m.indices[2][0], m.indices[2][1]);
      info.cls = info.cls ?? +m[1];
      info.num = info.num ?? +m[2];
    });
    matchAll(/(졸업\s*대장\s*번호|발급\s*번호|문서\s*확인\s*번호|확인\s*번호|문서\s*번호)\s*:?\s*\t?\s*([A-Za-z0-9가-힣\-]+(?:[\s-][A-Za-z0-9\-]+)*)/dg, (m, r, pg) => {
      if (/^(구분|학년)/.test(m[2])) return;
      add("docno", pg.index, r, m.indices[2][0], m.indices[2][1]);
    });
    eachRow((r, pg) => {
      if (r.y0 < pg.height * 0.9) return;
      for (const m of r.text.matchAll(/\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일/dg)) add("printinfo", pg.index, r, m.index, m.index + m[0].length);
    });
    const segmentsOf = (row) => {
      const segs = [];
      let start = 0;
      for (let i2 = 0; i2 <= row.text.length; i2++) {
        if (i2 === row.text.length || row.text[i2] === "	") {
          if (i2 > start) segs.push([start, i2]);
          start = i2 + 1;
        }
      }
      return segs.map(([a, b]) => ({ a, b, sr: spanRect(row, a, b) })).filter((x3) => x3.sr);
    };
    const columnScan = ({ cat, head, prev, next, stop, strip }) => {
      let col = null;
      for (const pg of pages) {
        for (const r of pg.rows) {
          const hm = r.text.match(head);
          if (hm) {
            const hr = spanRect(r, hm.index, hm.index + hm[0].length).rect;
            const near = pg.rows.filter((x3) => Math.abs(x3.oy - r.oy) <= 10);
            const find = (re) => {
              for (const x3 of near) {
                const m = x3.text.match(re);
                if (m) return spanRect(x3, m.index, m.index + m[0].length).rect;
              }
              return null;
            };
            const pr = prev && find(prev), nx = next && find(next);
            col = { L: pr ? (pr[2] + hr[0]) / 2 : hr[0] - 30, R: nx ? (hr[2] + nx[0]) / 2 : hr[2] + 30, headBottom: Math.max(...near.map((x3) => x3.oy)), page: pg.index, head };
            continue;
          }
          if (!col) continue;
          if (stop.test(r.text)) {
            col = null;
            continue;
          }
          if (col.page === pg.index && r.oy <= col.headBottom + 0.5) continue;
          if (col.page !== pg.index) {
            const again = pg.rows.find((x3) => head.test(x3.text));
            if (again && r.oy <= again.oy + 10) continue;
          }
          if (r.y0 > pg.height * 0.9 || r.y1 < pg.height * 0.06) continue;
          const inCol = segmentsOf(r).filter((sg) => {
            const c = (sg.sr.rect[0] + sg.sr.rect[2]) / 2;
            return c >= col.L && c <= col.R;
          });
          if (!inCol.length) continue;
          const a = inCol[0].a, b = inCol[inCol.length - 1].b;
          const seg = r.text.slice(a, b);
          const pm = strip ? seg.match(strip) : null;
          const off = pm ? pm[0].length : 0;
          const rest = seg.slice(off).replace(/[\s\t]/g, "");
          if (rest.length < 1 || /^해당사항없음$/.test(rest)) continue;
          add(cat, pg.index, r, a + off, b);
        }
      }
    };
    const SECTION_STOP = /^\s*\d{1,2}\s*\.\s*[가-힣]|^\s*<[^>]+>\s*$|교과학습발달상황|창의적\s*체험활동상황/;
    columnScan({ cat: "volunteer", head: /장소\s*또는\s*주관\s*기관명/, prev: /일자\s*또는\s*기간/, next: /활동\s*내용/, stop: SECTION_STOP, strip: /^\s*\((학교|기관|개인|단체)\)\s*\t?\s*/ });
    columnScan({ cat: "award", head: /수\s*여\s*기\s*관/, prev: /수\s*상\s*연\s*월\s*일/, next: /참\s*가\s*대\s*상/, stop: SECTION_STOP });
    const schoolTerms = (full) => {
      const stem = full.replace(/(고등학교|중학교|초등학교|학교)$/, "");
      const kind = (full.match(/(고등학교|중학교|초등학교)$/) || [""])[0];
      const out = [];
      const sp = stem.split("").map(esc).join("\\s*");
      const after = "(?:장(?![가-힣])|(?=[은는이가을를의에와과도로만]|[^가-힣]|$))";
      if (kind === "고등학교") out.push(new RegExp(`${sp}\\s*(?:고등학교|고교)${after}?|${sp}\\s*고${after}`, "dg"));
      else if (kind === "중학교") out.push(new RegExp(`${sp}\\s*중학교${after}?|${sp}\\s*중${after}`, "dg"));
      else out.push(new RegExp(`${sp}\\s*${esc(kind)}`, "dg"));
      if (stem.length >= 2) out.push(new RegExp(`(?<![가-힣])${sp}(?![가-힣])`, "dg"));
      return out;
    };
    if (info.currentSchool) for (const re of schoolTerms(info.currentSchool)) matchAll(re, (m, r, pg) => add("school", pg.index, r, m.index, m.index + m[0].length));
    for (const s of info.otherSchools) for (const re of schoolTerms(s)) matchAll(re, (m, r, pg) => add("otherschool", pg.index, r, m.index, m.index + m[0].length));
    if (!info.currentSchool) warnings.push("본교 학교명을 찾지 못했습니다. '학교 관련 단어'에 학교명을 등록해 주세요.");
    const spaced = (w) => w.split("").map(esc).join("\\s*");
    if (info.name) {
      matchAll(new RegExp(spaced(info.name), "dg"), (m, r, pg) => add("name", pg.index, r, m.index, m.index + m[0].length));
      if (info.name.length === 3) {
        const given = info.name.slice(1);
        matchAll(new RegExp(`(?<![가-힣])${esc(info.name[0])}?\\s*${spaced(given)}(?=[이가은는을를의와과도아야]?(?![가-힣]))`, "dg"), (m, r, pg) => {
          if (m[0].replace(/\s/g, "") === info.name) return;
          add("givenname", pg.index, r, m.index, m.index + m[0].length);
        });
      }
    }
    const teacherList = [.../* @__PURE__ */ new Set([...info.teachers, ...opts.teachers || []])].filter((t) => t && t.length >= 2 && t !== info.name);
    for (const t of teacherList) matchAll(new RegExp(spaced(t), "dg"), (m, r, pg) => add("teacher", pg.index, r, m.index, m.index + m[0].length));
    const wrapParts = (word, cat) => {
      const w = word.replace(/\s/g, "");
      if (w.length < 4) return;
      const minLen = Math.max(2, Math.ceil(w.length * 0.5));
      for (let k = w.length - 1; k >= minLen; k--) {
        const pre = w.slice(0, k), suf = w.slice(w.length - k);
        matchAll(new RegExp(`(?<![가-힣])${spaced(pre)}\\s*(?=\\t|$)`, "dg"), (m, r, pg) => add(cat, pg.index, r, m.index, m.index + m[0].length, { note: "줄바꿈으로 잘린 부분" }));
        if (/^(?:고?등?학교|중학교|대학교|학교|교|공원|센터|도서관|복지관|병원)$/.test(suf)) continue;
        matchAll(new RegExp(`(?:^|(?<=\\t))\\s*${spaced(suf)}(?![가-힣]{2})`, "dg"), (m, r, pg) => add(cat, pg.index, r, m.index, m.index + m[0].length, { note: "줄바꿈으로 잘린 부분" }));
      }
    };
    for (const w of opts.customTerms || []) {
      if (!w || w.replace(/\s/g, "").length < 2) continue;
      matchAll(new RegExp(spaced(w.replace(/\s/g, "")), "dg"), (m, r, pg) => add("custom", pg.index, r, m.index, m.index + m[0].length));
      wrapParts(w, "custom");
    }
    if (info.currentSchool) wrapParts(info.currentSchool, "school");
    matchAll(/[가-힣]{2,12}(?:공원|도서관|구청|시청|군청|도청|행정복지센터|주민센터|복지관|복지센터|요양원|요양병원|박물관|미술관|기념관|문화원|문화재단|청소년수련관|수련관|수련원|병원|보건소|경찰서|소방서|초등학교|중학교|대학교|교육청|교육지원청|아파트|빌라|마을)/dg, (m, r, pg) => {
      if (/^(고등학교|중학교|초등학교)$/.test(m[0])) return;
      add("suspect", pg.index, r, m.index, m.index + m[0].length);
    });
    pages.forEach((pg) => pg.images.forEach((bb) => items.push({ id: "i" + ++uid, cat: "image", page: pg.index, rect: bb, size: 0, text: "이미지", on: true })));
    parseGrades(pages, info);
    matchAll(/희망\s*분야\s*\t?\s*([^\t]*)/dg, (m) => info.careers.push(m[1].trim()));
    if (info.entryYear && info.grade) info.schoolYear = info.entryYear + info.grade - 1;
    else if (info.printYear) info.schoolYear = info.printYear;
    if (info.entryYear) info.scale = info.entryYear >= 2025 ? 5 : 9;
    else if (info.creditWord) info.scale = info.creditWord === "학점" ? 5 : 9;
    if (!info.grade) {
      const yrs = info.gradeRows.map((g) => g.year).filter(Boolean);
      if (yrs.length) info.grade = Math.max(...yrs);
    }
    const dedup = [];
    for (const it of items) {
      if (dedup.some((d) => d.cat === it.cat && d.page === it.page && Math.abs(d.rect[0] - it.rect[0]) < 0.5 && Math.abs(d.rect[1] - it.rect[1]) < 0.5 && Math.abs(d.rect[2] - it.rect[2]) < 0.5)) continue;
      dedup.push(it);
    }
    for (const it of dedup) it.on = CAT[it.cat].on;
    const noText = textlessPages(pages);
    if (noText.length) warnings.push(`${pageList(noText, pages.length)}에는 글자가 없습니다. 스캔한 그림 PDF일 수 있고, 글자가 없으면 개인정보를 찾지 못하며 재검사도 할 수 없습니다. 나이스에서 바로 출력한 PDF를 쓰세요.`);
    return { pages: pages.map((p) => ({ index: p.index, width: p.width, height: p.height })), items: dedup, info, warnings, unreadable: countUnreadable(pages), noText };
  }
  function parseGrades(pages, info) {
    let header = null, year = null;
    for (const pg of pages) {
      for (const r of pg.rows) {
        const ym = r.text.match(/\[\s*(\d)\s*학년\s*\]/);
        if (ym) year = +ym[1];
        if (/과목/.test(r.text) && /(학점|단위)/.test(r.text) && /성취도|원점수/.test(r.text)) {
          const hrows = pg.rows.filter((x3) => Math.abs(x3.oy - r.oy) <= 10);
          const pos = (re) => {
            for (const hr of hrows) {
              const m = hr.text.match(re);
              if (m) {
                const sr = spanRect(hr, m.index, m.index + m[0].length);
                if (sr) return sr.rect;
              }
            }
            return null;
          };
          header = { gyo: pos(/교과/), sub: pos(/과목/), cr: pos(/학점|단위수|단위/), raw: pos(/원점수/), rank: pos(/석차/) };
          info.creditWord = info.creditWord || (r.text.match(/학점|단위/) || [])[0];
          continue;
        }
        if (!header || !header.rank || !header.cr || !header.raw) continue;
        const rm = r.text.match(/\d{1,3}(?:\.\d+)?\s*\/\s*\d{1,3}(?:\.\d+)?/);
        if (!rm) continue;
        const rawRect = spanRect(r, rm.index, rm.index + rm[0].length).rect;
        if (Math.abs(rawRect[0] - header.raw[0]) > 40) continue;
        const near = (x0, x1, dy) => pg.rows.filter((x3) => Math.abs(x3.oy - r.oy) <= dy).map((x3) => x3.chars.filter((c) => (c.x0 + c.x1) / 2 >= x0 && (c.x0 + c.x1) / 2 <= x1).map((c) => c.c).join("")).join("").replace(/\s+/g, "");
        const credits = parseFloat(near(header.cr[0] - 8, header.cr[2] + 8, 2));
        const rankTxt = near(header.rank[0] - 10, header.rank[2] + 10, 2);
        const rank = parseInt((rankTxt.match(/^\d/) || [])[0]);
        const subject = near(header.gyo ? (header.gyo[2] + header.sub[0]) / 2 : header.sub[0] - 30, header.sub[2] + 30, 9);
        const gyo = header.gyo ? near(header.gyo[0] - 20, header.gyo[2] + 22, 9) : "";
        if (!isFinite(credits) || !isFinite(rank)) continue;
        info.gradeRows.push({ year, gyo, subject, credits, rank });
      }
    }
  }
  function computeAverage(info, opts = {}) {
    const group = (g) => {
      if (/^국어/.test(g.gyo)) return "국";
      if (/수학/.test(g.gyo)) return "수";
      if (/영어/.test(g.gyo)) return "영";
      if (/사회|역사|도덕/.test(g.gyo)) return !opts.includeKoreanHistory && /한국사/.test(g.subject) ? null : "사";
      if (/과학/.test(g.gyo)) return /실험/.test(g.subject) ? null : "과";
      return null;
    };
    const acc = {}, all = { s: 0, c: 0 };
    for (const g of info.gradeRows) {
      const k = group(g);
      if (!k) continue;
      acc[k] = acc[k] || { s: 0, c: 0 };
      acc[k].s += g.rank * g.credits;
      acc[k].c += g.credits;
      all.s += g.rank * g.credits;
      all.c += g.credits;
    }
    const r = (x3) => x3 && x3.c ? Math.round(x3.s / x3.c * 100) / 100 : null;
    return { avg: r(all), 국: r(acc["국"]), 영: r(acc["영"]), 수: r(acc["수"]), 사: r(acc["사"]), 과: r(acc["과"]), credits: all.c };
  }
  function redact(bytes, analysis, settings) {
    const { code, catModes, catOn, watermark } = settings;
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const font = new mupdf.Font("KoSans", fontBytes2);
    const fontRef = doc.addFont(font);
    const enabled = analysis.items.filter((it) => it.on && catOn[it.cat]);
    const missingGlyphs = /* @__PURE__ */ new Set();
    const encode = (text) => {
      let hex = "", w = 0;
      for (const ch of text) {
        const gid = font.encodeCharacter(ch.codePointAt(0));
        if (!gid) {
          missingGlyphs.add(ch);
          continue;
        }
        hex += gid.toString(16).padStart(4, "0");
        w += font.advanceGlyph(gid, 0);
      }
      return { hex, w };
    };
    for (const pg of analysis.pages) {
      const page = doc.loadPage(pg.index);
      const pitems = enabled.filter((it) => it.page === pg.index);
      const groups = [];
      for (const it of pitems.filter((i2) => i2.cat !== "image").sort((a, b) => PRIORITY.indexOf(a.cat) - PRIORITY.indexOf(b.cat))) {
        const g = groups.find((g2) => overlap(g2.rect, it.rect));
        if (g) {
          g.rect = union(g.rect, it.rect);
          g.size = Math.max(g.size, it.size);
          g.manual = g.manual || !!it.manual;
          g.cont = g.cont && !!it.cont;
        } else groups.push({ rect: it.rect.slice(), size: it.size, cat: it.cat, manual: !!it.manual, cont: !!it.cont });
      }
      for (const g of groups) {
        const a = page.createAnnotation("Redact");
        const hgt = g.rect[3] - g.rect[1];
        const band = g.manual ? 0 : Math.min(hgt * 0.3, 3);
        a.setRect([g.rect[0] + 0.4, g.rect[1] + band, g.rect[2] - 0.4, g.rect[3] - band]);
      }
      for (const it of pitems.filter((i2) => i2.cat === "image")) {
        const a = page.createAnnotation("Redact");
        a.setRect(it.rect);
      }
      if (groups.length || pitems.some((i2) => i2.cat === "image")) {
        page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_REMOVE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
      }
      for (const an of page.getAnnotations()) page.deleteAnnotation(an);
      const inv = mupdf.Matrix.invert(page.getTransform());
      let content = "";
      const writeText = (text, rect, size, gray = 0) => {
        const { hex, w } = encode(text);
        if (!hex) return;
        const boxW = Math.max(rect[2] - rect[0], 8);
        let fs = size || 9;
        if (w * fs > boxW + 4) fs = Math.max(5, (boxW + 4) / w);
        const x3 = rect[0];
        const baseY = rect[3] - (rect[3] - rect[1] - fs) / 2 - fs * 0.12;
        const p = mupdf.Matrix.transformPoint ? null : null;
        const [px, py] = tp(inv, [x3, baseY]);
        content += `BT /KoSub ${fs.toFixed(2)} Tf ${gray} g 1 0 0 1 ${px.toFixed(2)} ${py.toFixed(2)} Tm <${hex}> Tj ET
`;
      };
      for (const g of groups) {
        const mode = catModes[g.cat];
        if (g.cont) continue; // 여러 줄 주소의 둘째 줄부터는 ○○를 다시 쓰지 않음
        if (mode === "code") writeText(code, g.rect, g.size);
        else if (mode === "circle") writeText("○○", g.rect, g.size);
      }
      if (watermark) {
        const wmSize = 7.5;
        const { w } = encode(watermark);
        const x3 = pg.width - 24 - w * wmSize;
        writeText(watermark, [x3, 14, pg.width - 24, 24], wmSize, 0.45);
      }
      if (content) {
        const pobj = page.getObject();
        let res = pobj.getInheritable("Resources");
        if (res.isNull()) {
          res = doc.newDictionary();
        } else res = res.resolve();
        const newRes = doc.newDictionary();
        res.forEach((v, k) => newRes.put(k, v));
        let fonts = newRes.get("Font");
        const newFonts = doc.newDictionary();
        if (!fonts.isNull()) fonts.resolve().forEach((v, k) => newFonts.put(k, v));
        newFonts.put("KoSub", fontRef);
        newRes.put("Font", newFonts);
        pobj.put("Resources", newRes);
        const qs = doc.addStream("q\n", {});
        const Qs = doc.addStream("\nQ\n" + content, {});
        const old = pobj.get("Contents");
        const arr = doc.newArray();
        arr.push(qs);
        if (old.isArray()) {
          for (let i2 = 0; i2 < old.length; i2++) arr.push(old.get(i2));
        } else if (!old.isNull()) arr.push(old);
        arr.push(Qs);
        pobj.put("Contents", arr);
      }
    }
    const trailer = doc.getTrailer();
    trailer.delete("Info");
    const root = trailer.get("Root");
    for (const k of ["Metadata", "Outlines", "Names", "PieceInfo", "OpenAction", "AcroForm", "StructTreeRoot", "MarkInfo"]) root.delete(k);
    for (let i2 = 0; i2 < doc.countPages(); i2++) {
      const po = doc.loadPage(i2).getObject();
      for (const k of ["Metadata", "PieceInfo", "Thumb", "StructParents"]) po.delete(k);
    }
    if (settings.subsetFonts) {
      try {
        doc.subsetFonts();
      } catch (e) {
      }
    }
    // clean 옵션은 글꼴 구성에 따라 쪽과 글꼴의 연결을 망가뜨려 글자가 깨지므로 넣지 않는다
    const out = doc.saveToBuffer("garbage=deduplicate,compress").asUint8Array().slice();
    doc.destroy?.();
    return { bytes: out, missingGlyphs: [...missingGlyphs] };
  }
  function verify(outBytes, analysis, settings) {
    const doc = mupdf.Document.openDocument(outBytes, "application/pdf");
    const pages = [];
    let annots = 0;
    for (let i2 = 0; i2 < doc.countPages(); i2++) {
      const page = doc.loadPage(i2);
      const { rows, images } = readPage(page);
      pages.push({ index: i2, rows, images });
      annots += page.getAnnotations().length;
    }
    const meta = ["info:Title", "info:Author", "info:Subject", "info:Keywords", "info:Creator", "info:Producer"].map((k) => doc.getMetaData(k)).filter(Boolean);
    doc.destroy?.();
    const text = pages.map((p) => p.rows.map((r) => r.text).join("\n")).join("\n");
    const flat = text.replace(/\s+/g, "");
    const terms = /* @__PURE__ */ new Map();
    const { info } = analysis;
    const addTerm2 = (t, cat, why) => {
      const k = (t || "").replace(/\s+/g, "");
      if (k.length >= 2 && !/^\d{1,4}$/.test(k) && !terms.has(k)) terms.set(k, { cat, why: why || CAT[cat].label });
    };
    if (settings.catOn.name) addTerm2(info.name, "name");
    if (settings.catOn.school && info.currentSchool) {
      addTerm2(info.currentSchool, "school");
      addTerm2(info.currentSchool.replace(/고등학교$/, ""), "school", "본교 학교명(약칭)");
    }
    if (settings.catOn.otherschool) for (const sc of info.otherSchools) addTerm2(sc, "otherschool");
    if (settings.catOn.teacher) for (const t of [...info.teachers, ...settings.teachers || []]) addTerm2(t, "teacher");
    if (settings.catOn.custom) for (const w of settings.customTerms || []) addTerm2(w, "custom");
    for (const it of analysis.items) {
      if (!it.on || !settings.catOn[it.cat] || it.manual) continue;
      if (["ssn", "address", "volunteer", "award", "docno", "printinfo"].includes(it.cat)) addTerm2(it.text.replace(/^\((학교|기관|개인|단체)\)/, ""), it.cat);
    }
    const keptOn = (page, rect) => analysis.items.some((it) => it.page === page && (!it.on || !settings.catOn[it.cat]) && Math.min(it.rect[2], rect[2]) - Math.max(it.rect[0], rect[0]) > 0.5 && Math.min(it.rect[3], rect[3]) - Math.max(it.rect[1], rect[1]) > 0.5);
    const residual = [];
    const spacedRe = (t) => new RegExp(t.split("").map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"), "dg");
    for (const [t, meta2] of terms) {
      let foundAt = false;
      for (const pg of pages) {
        for (const r of pg.rows) {
          for (const m of r.text.matchAll(spacedRe(t))) {
            const sr = spanRect(r, m.index, m.index + m[0].length);
            if (!sr) continue;
            foundAt = true;
            if (keptOn(pg.index, sr.rect)) continue;
            if (residual.some((x3) => x3.page === pg.index && x3.rect && sr.rect[0] >= x3.rect[0] - 0.5 && sr.rect[2] <= x3.rect[2] + 0.5 && Math.abs(sr.rect[1] - x3.rect[1]) < 2)) continue;
            const before = r.text.slice(Math.max(0, m.index - 18), m.index).replace(/\t+/g, " ");
            const after = r.text.slice(m.index + m[0].length, m.index + m[0].length + 18).replace(/\t+/g, " ");
            residual.push({ kind: "text", term: t, cat: meta2.cat, why: meta2.why, page: pg.index, rect: sr.rect, before, match: m[0], after });
          }
        }
        if (!foundAt) {
          const pflat = pg.rows.map((r) => r.text).join("").replace(/\s+/g, "");
          const idx = pflat.indexOf(t);
          if (idx >= 0) {
            foundAt = true;
            residual.push({ kind: "text", term: t, cat: meta2.cat, why: meta2.why + " (줄바꿈에 걸침)", page: pg.index, rect: null, before: pflat.slice(Math.max(0, idx - 14), idx), match: t, after: pflat.slice(idx + t.length, idx + t.length + 14) });
          }
        }
      }
    }
    // 찾아낸 항목과 상관없이, 결과에 주소·주민등록번호 모양의 글이 남아 있는지 한 번 더 봄(처음부터 못 찾은 항목 대비)
    const checkShape = (cat, re, why) => {
      if (!settings.catOn[cat]) return;
      for (const pg of pages) for (const r of pg.rows) for (const m of r.text.matchAll(re)) {
        const [a, b] = m.indices[1] || m.indices[0];
        const sr = spanRect(r, a, b);
        if (!sr) continue;
        // 교사가 일부러 남긴 같은 종류의 항목만 건너뜀(주소 안의 '○○아파트' 같은 의심 단어가 꺼져 있어도 주소는 알림)
        if (analysis.items.some((it) => it.page === pg.index && it.cat === cat && !it.on && overlap(it.rect, sr.rect))) continue;
        if (residual.some((x3) => x3.page === pg.index && x3.rect && overlap(x3.rect, sr.rect))) continue;
        const match = r.text.slice(a, b);
        residual.push({ kind: "text", term: match.replace(/\s+/g, ""), cat, why, page: pg.index, rect: sr.rect, before: r.text.slice(Math.max(0, a - 18), a).replace(/\t+/g, " "), match, after: r.text.slice(b, b + 18).replace(/\t+/g, " ") });
      }
    };
    checkShape("ssn", /\d{6}\s*-\s*[\d*]{7}/dg, "주민등록번호 모양의 글");
    checkShape("address", /(?<=^|\t)\s*주\s*소\s*(?::\s*\t?|\t)\s*([가-힣][^\t]*(?:\t[^\t]+)*)/dg, "주소 칸에 남은 글");
    checkShape("address", /[가-힣]{2,7}(?:도|시)\s+(?:[가-힣]{1,5}(?:시|군|구)\s+){1,2}(?:[가-힣]{1,5}(?:읍|면)\s+)?[가-힣\d]{1,12}(?:로|길)\s*\d+(?:-\d+)?[^\t]*/dg, "주소 모양의 글");
    if (settings.catOn.image) {
      for (const pg of pages) for (const bb of pg.images) if (!keptOn(pg.index, bb))
        residual.push({ kind: "image", term: "이미지", cat: "image", why: CAT.image.label, page: pg.index, rect: bb, before: "", match: "이미지", after: "" });
    }
    residual.sort((x3, y) => x3.page - y.page || (x3.rect ? x3.rect[1] : 0) - (y.rect ? y.rect[1] : 0) || (x3.rect ? x3.rect[0] : 0) - (y.rect ? y.rect[0] : 0));
    residual.forEach((r, i2) => r.no = i2 + 1);
    const problems = [];
    if (residual.length) problems.push(`익명화되지 않은 항목 ${residual.length}개`);
    // 결과에서 글자를 읽지 못하면 남은 정보가 있어도 찾을 수 없으므로 통과시키지 않는다
    const broken = countUnreadable(pages) - (analysis.unreadable || 0);
    if (broken > 0) problems.push(`읽을 수 없게 된 글자가 ${broken}개 있어 남은 정보를 확인할 수 없음`);
    // 글자가 없는 쪽은 남은 정보가 있어도 찾을 수 없으므로 통과시키지 않는다(스캔한 그림 PDF).
    // 결과 PDF에는 워터마크 글자가 들어가므로 결과가 아니라 원본을 분석할 때 찾은 쪽을 쓴다
    const noText = analysis.noText || [];
    if (noText.length) problems.push(`${pageList(noText, pages.length)}에는 글자가 없어 검사할 수 없음`);
    if (annots) problems.push(`주석 ${annots}개가 남아 있음`);
    if (meta.length) problems.push(`문서 정보가 남아 있음: ${meta.join(", ")}`);
    if (!flat.includes(settings.code) && settings.catOn.name && settings.catModes.name === "code") problems.push("식별코드가 결과 파일에 기록되지 않음");
    return { ok: problems.length === 0, problems, residual, text, noText };
  }
  return { analyze, redact, verify, computeAverage, readPage, splitStudents, extractPages };
}
function countUnreadable(pages) {
  return pages.reduce((n, p) => n + p.rows.reduce((k, r) => k + (r.text.match(/\ufffd/g) || []).length, 0), 0);
}
function textlessPages(pages) {
  return pages.filter((p) => p.rows.every((r) => !r.text.replace(/\s+/g, ""))).map((p) => p.index);
}
function pageList(idx, total) {
  if (idx.length === total && total > 1) return `이 파일의 모든 쪽(${total}쪽)`;
  const parts = [];
  for (let i2 = 0; i2 < idx.length; ) {
    let j = i2;
    while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++;
    parts.push(j > i2 ? `${idx[i2] + 1}~${idx[j] + 1}` : `${idx[i2] + 1}`);
    i2 = j + 1;
  }
  return parts.join(", ") + "쪽";
}
function tp(m, [x3, y]) {
  return [x3 * m[0] + y * m[2] + m[4], x3 * m[1] + y * m[3] + m[5]];
}
function overlap(a, b) {
  const ix = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const iy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return ix > -0.5 && iy > Math.min(a[3] - a[1], b[3] - b[1]) * 0.5;
}
function union(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}
function buildFileName({ grade, scale, avg, career, code }) {
  const g = grade ? `${grade}학년` : "학년미상";
  const s = avg != null ? `${scale ? scale + "등급" : ""}${avg.toFixed(1)}` : "등급미상";
  let c = (career || "").replace(/[\\/:*?"<>|\t\r\n]/g, " ").replace(/\s+/g, "").slice(0, 20) || "진로미기재";
  return `${g}_${s}_${c}_${code}.pdf`;
}

export { makeEngine, CATEGORIES, CAT, randomCode, buildFileName };
