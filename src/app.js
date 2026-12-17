import * as mupdf from "mupdf";
import { zipSync } from "fflate";
import { makeEngine, CATEGORIES, CAT, randomCode, buildFileName } from "./engine.js";
import { buildXlsx } from "./xlsx.js";

var $ = (s, el = document) => el.querySelector(s);
var h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === void 0 || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k in el && k !== "list") {
      try {
        el[k] = v;
      } catch {
        el.setAttribute(k, v);
      }
    } else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== void 0 && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
};
var fontBytes = Uint8Array.from(atob(window.__KOFONT__), (c) => c.charCodeAt(0));
var engine = makeEngine(mupdf, fontBytes);
var MODE_LABEL = { code: "식별코드", blank: "공란", circle: "○○", remove: "삭제" };
var CAT_COLOR = {
  name: "#d6336c",
  ssn: "#c92a2a",
  address: "#e8590c",
  classno: "#f08c00",
  school: "#1971c2",
  otherschool: "#4263eb",
  teacher: "#7048e8",
  schooldate: "#0c8599",
  printinfo: "#495057",
  docno: "#862e9c",
  award: "#b5651d",
  volunteer: "#2b8a3e",
  custom: "#5c940d",
  suspect: "#a61e4d",
  givenname: "#e64980",
  gender: "#868e96",
  image: "#0ca678"
};
var state = {
  files: [],
  // { id, name, bytes, analysis, code, meta, reviewed, render, result, override }
  current: null,
  catOn: Object.fromEntries(CATEGORIES.map((c) => [c.key, c.on])),
  catModes: Object.fromEntries(CATEGORIES.map((c) => [c.key, c.mode])),
  customTerms: [],
  teachers: [],
  includeKH: true,
  nameInMap: false,
  autoSplit: true,
  watermark: "익명화 자료 · 교내 활용 한정",
  usedCodes: /* @__PURE__ */ new Set(),
  exported: null
};
var fid = 0;
async function addFiles(fileList) {
  const pdfs = [...fileList].filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) return toast("PDF 파일만 넣을 수 있습니다.");
  busy(true, `${pdfs.length}개 파일 분석 중…`);
  const splitMsgs = [];
  for (const f of pdfs) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    // 한 파일에 여러 학생이 들어 있으면 학생별 파일로 나눔
    let pieces = [{ bytes, name: f.name, split: null }];
    if (state.autoSplit) {
      try {
        const parts = engine.splitStudents(bytes);
        if (parts.length > 1) {
          $("#busyText").textContent = `${f.name}: 학생 ${parts.length}명으로 나누는 중…`;
          await tick();
          pieces = parts.map((p, j) => ({
            bytes: engine.extractPages(bytes, p.from, p.to),
            name: `${f.name} · ${j + 1}/${parts.length}번째 학생`,
            split: { orig: f.name, idx: j + 1, total: parts.length, from: p.from + 1, to: p.to + 1, warn: p.warn },
          }));
          splitMsgs.push(`${f.name} → 학생 ${parts.length}명`);
        }
      } catch (e) { /* 나누기에 실패하면 한 파일로 처리 */ }
    }
    for (const pc of pieces) {
      const rec = { id: "f" + ++fid, name: pc.name, bytes: pc.bytes, split: pc.split, reviewed: false, render: null, result: null, override: false, manual: [] };
      rec.code = randomCode(5, state.usedCodes);
      try {
        runAnalysis(rec);
      } catch (e) {
        rec.error = "PDF를 읽지 못했습니다: " + (e.message || e);
      }
      state.files.push(rec);
      await tick();
    }
  }
  if (splitMsgs.length) toast(`여러 학생이 든 파일을 학생별로 나눴습니다: ${splitMsgs.join(", ")}. 나뉜 경계를 꼭 확인하세요.`);
  busy(false);
  state.exported = null;
  if (!state.current && state.files.length) state.current = state.files[0].id;
  renderAll();
}
function runAnalysis(rec, keepToggles = false) {
  const prev = rec.analysis;
  const a = engine.analyze(rec.bytes, { customTerms: state.customTerms, teachers: state.teachers });
  a.items.push(...rec.manual);
  if (keepToggles && prev) {
    const key = (it) => `${it.cat}|${it.page}|${it.rect.map((v) => v.toFixed(1)).join(",")}`;
    const off = new Set(prev.items.filter((i2) => !i2.on).map(key));
    const on = new Set(prev.items.filter((i2) => i2.on).map(key));
    for (const it of a.items) {
      const k = key(it);
      if (off.has(k)) it.on = false;
      else if (on.has(k)) it.on = true;
    }
  }
  rec.analysis = a;
  const avg = engine.computeAverage(a.info, { includeKoreanHistory: state.includeKH });
  const old = rec.meta || {};
  rec.meta = {
    schoolYear: old.edited?.schoolYear ? old.schoolYear : a.info.schoolYear ?? "",
    grade: old.edited?.grade ? old.grade : a.info.grade ?? "",
    cls: old.edited?.cls ? old.cls : a.info.cls ?? "",
    num: old.edited?.num ? old.num : a.info.num ?? "",
    scale: old.edited?.scale ? old.scale : a.info.scale ?? "",
    avg: old.edited?.avg ? old.avg : avg.avg ?? "",
    career: old.edited?.career ? old.career : a.info.careers.filter(Boolean).at(-1) || "",
    field: old.field || "",
    name: a.info.name,
    sub: avg,
    edited: old.edited || {}
  };
  rec.result = null;
}
function reanalyzeAll() {
  busy(true, "다시 탐지하는 중…");
  setTimeout(() => {
    for (const f of state.files) if (f.analysis) runAnalysis(f, true);
    state.exported = null;
    busy(false);
    renderAll();
  }, 30);
}
function renderPages(rec) {
  if (rec.render) return rec.render;
  const doc = mupdf.Document.openDocument(rec.bytes, "application/pdf");
  const scale = 1.5;
  rec.render = { scale, pages: [] };
  for (let i2 = 0; i2 < doc.countPages(); i2++) {
    const pg = doc.loadPage(i2);
    const pix = pg.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const url = URL.createObjectURL(new Blob([pix.asPNG()], { type: "image/png" }));
    rec.render.pages.push({ url, w: pix.getWidth(), h: pix.getHeight() });
    pix.destroy?.();
  }
  doc.destroy?.();
  return rec.render;
}
function renderAll() {
  renderSidebar();
  renderMain();
  renderExportBar();
}
function renderSidebar() {
  const list = $("#fileList");
  list.replaceChildren();
  if (!state.files.length) list.append(h("p", { class: "muted small" }, "아직 추가한 파일이 없습니다."));
  for (const f of state.files) {
    const warn = f.error || f.analysis?.warnings.length;
    const nres = (f.residual || []).filter((r) => !r.handled).length;
    const status = f.error ? ["오류", "bad"] : f.result ? f.result.verify.ok || f.override ? ["처리 완료", "good"] : [`미처리 항목 ${f.residual?.length || 0}개`, "bad"] : f.reviewed ? ["검토 완료", "good"] : ["검토 필요", "todo"];
    list.append(h(
      "button",
      { class: "file" + (state.current === f.id ? " active" : ""), onclick: () => {
        state.current = f.id;
        renderAll();
      } },
      h("span", { class: "fname" }, f.name),
      h(
        "span",
        { class: "frow" },
        h("span", { class: "chip " + status[1] }, status[0]),
        warn ? h("span", { class: "chip warn" }, "주의") : null,
        !f.result && nres ? h("span", { class: "chip bad" }, `남은 항목 ${nres}`) : null,
        f.analysis ? h("span", { class: "muted small" }, `${f.analysis.pages.length}쪽 · ${f.code}`) : null
      )
    ));
  }
  $("#fileCount").textContent = state.files.length ? `${state.files.filter((f) => f.reviewed).length} / ${state.files.length} 검토` : "";
  const cats = $("#catTable");
  cats.replaceChildren();
  for (const c of CATEGORIES) {
    const sel = h(
      "select",
      { disabled: c.modes.length < 2, onchange: (e) => {
        state.catModes[c.key] = e.target.value;
        invalidate();
        renderMain();
      } },
      c.modes.map((m) => h("option", { value: m, selected: state.catModes[c.key] === m }, MODE_LABEL[m]))
    );
    cats.append(h(
      "label",
      { class: "catrow" },
      h("input", { type: "checkbox", checked: state.catOn[c.key], onchange: (e) => {
        state.catOn[c.key] = e.target.checked;
        invalidate();
        renderMain();
      } }),
      h("span", { class: "dot", style: `background:${CAT_COLOR[c.key]}` }),
      h("span", { class: "catname" }, c.label),
      sel
    ));
  }
}
function invalidate() {
  for (const f of state.files) f.result = null;
  state.exported = null;
  renderExportBar();
}
function currentRec() {
  return state.files.find((f) => f.id === state.current);
}
function renderMain() {
  const main = $("#main");
  const rec = currentRec();
  main.replaceChildren();
  if (!rec) {
    const step = (n, title, where, body) => h("li", { class: "gstep" },
      h("span", { class: "gnum" }, n),
      h("div", {}, h("div", { class: "gtitle" }, title, where ? h("span", { class: "gwhere" }, where) : null), h("div", { class: "gbody" }, body)));
    const btn = (label, cls, body) => h("div", { class: "gbtn" }, h("span", { class: "gbtn-label " + cls }, label), h("span", { class: "gbody" }, body));
    main.append(h("div", { class: "guide" },
      h("div", { class: "gdrop", onclick: () => $("#fileInput").click() },
        h("div", { class: "empty-art" }, "PDF"),
        h("h2", {}, "학생부 PDF를 이곳에 끌어다 놓으세요"),
        h("p", { class: "muted" }, "또는 눌러서 파일 선택 · 여러 개를 한꺼번에 넣을 수 있습니다 · 나이스에서 출력한 PDF(글자 선택이 되는 파일)")),
      h("section", { class: "gcard" },
        h("h3", {}, "사용 순서"),
        h("ol", { class: "gsteps" },
          step("1", "학교 관련 단어 등록", "왼쪽 2번 칸",
            "학교 약칭, 교내 행사·대회·동아리명처럼 학교를 짐작하게 하는 단어를 한 줄에 하나씩 적습니다. 선택 사항이지만 세특 본문 속 정보를 지우는 데 가장 큰 영향을 줍니다."),
          step("2", "PDF 넣기", "이 화면 또는 왼쪽 1번",
            "성명·주민번호·주소·반번호·학교명·교사명·출력 정보·사진을 자동으로 찾아 색 상자로 표시합니다. 한 파일에 여러 학생이 들어 있으면 학생별로 자동으로 나눕니다."),
          step("3", "파일마다 검토", "가운데 화면",
            "색 상자가 지워질 곳입니다. 상자를 누르면 빼거나 다시 넣고, 빈 곳을 드래그하면 지울 영역을 추가합니다. 학년·평균 등급·진로를 확인한 뒤 오른쪽 위 ‘검토 완료’를 누릅니다."),
          step("4", "익명화 실행 및 재검사 → 저장", "위쪽 막대",
            "모든 파일을 검토하면 실행 버튼이 켜집니다. 결과를 확인한 뒤 ① PDF 묶음, ② 대응표, ③ 분석용 목록을 저장합니다. 대응표에는 엑셀에서 꼭 암호를 거세요."))),
      h("section", { class: "gcard" },
        h("h3", {}, "위쪽 버튼은 이런 뜻입니다"),
        btn("익명화 실행 및 재검사", "primary",
          "검토한 내용대로 글자·사진을 실제로 지운 새 PDF를 만들고, 그 결과를 다시 읽어 남은 개인정보가 있는지 검사합니다. 남은 항목은 번호와 쪽수로 알려 줍니다. 모든 파일을 ‘검토 완료’로 표시해야 켜지며, 원본 PDF는 바뀌지 않습니다."),
        btn("① ② ③ 저장 버튼", "", "실행이 끝나면 나타납니다. 저장하기 전까지는 결과가 컴퓨터에 남지 않습니다."),
        btn("모두 지우기", "", "불러온 파일, 검토 내용, 결과를 화면에서 모두 비우고 처음으로 돌아갑니다. 컴퓨터에 있는 원본 PDF는 지워지지 않지만, 저장하지 않은 결과는 사라집니다."),
        btn("사용 방법", "", "이 안내를 언제든 다시 볼 수 있습니다.")),
      h("p", { class: "gsafe" }, "🔒 파일은 이 컴퓨터의 브라우저 안에서만 처리되며, 어디로도 전송되거나 저장되지 않습니다. 탭을 닫으면 모두 사라집니다.")));
    return;
  }
  if (rec.error) {
    main.append(h("div", { class: "card bad" }, rec.error));
    return;
  }
  const a = rec.analysis, m = rec.meta;
  const head = h(
    "div",
    { class: "rhead" },
    h(
      "div",
      {},
      h("div", { class: "muted small" }, "원본 파일"),
      h("div", { class: "rtitle" }, rec.name)
    ),
    h(
      "div",
      { class: "rhead-actions" },
      h("button", { class: "btn ghost", onclick: () => removeFile(rec) }, "목록에서 빼기"),
      h(
        "label",
        { class: "reviewed" + (rec.reviewed ? " on" : "") },
        h("input", { type: "checkbox", checked: rec.reviewed, onchange: (e) => {
          rec.reviewed = e.target.checked;
          renderAll();
          if (rec.reviewed) gotoNext();
        } }),
        rec.reviewed ? "검토 완료" : "검토 완료로 표시"
      )
    )
  );
  main.append(head);
  if (rec.split) {
    const sp = rec.split;
    main.append(h("div", { class: "card split" },
      h("strong", {}, `여러 학생이 든 파일에서 나눈 ${sp.idx}/${sp.total}번째 학생`),
      h("span", { class: "muted small" }, ` · 원본 「${sp.orig}」의 ${sp.from}–${sp.to}쪽`),
      sp.warn.map((w) => h("div", { class: "small bad-text" }, "⚠ " + w)),
      h("div", { class: "small muted" }, "첫 쪽이 이 학생의 표지(인적사항)이고, 마지막 쪽 다음에 다른 학생이 이어지지 않는지 확인하세요.")));
  }
  for (const w of a.warnings) main.append(h("div", { class: "card warn" }, "⚠ " + w));
  const fld = (label, key, attrs = {}) => h(
    "label",
    { class: "fld" },
    h("span", {}, label),
    h("input", { value: m[key] ?? "", ...attrs, oninput: (e) => {
      m[key] = e.target.value;
      m.edited[key] = true;
      invalidate();
      updateFilename();
    } })
  );
  const fnEl = h("code", { class: "fname-preview" });
  const updateFilename = () => {
    fnEl.textContent = outName(rec);
  };
  updateFilename();
  const sub = m.sub;
  main.append(h(
    "div",
    { class: "card info" },
    h(
      "div",
      { class: "info-grid" },
      fld("학년도", "schoolYear", { type: "number" }),
      fld("학년", "grade", { type: "number", min: 1, max: 3 }),
      fld("반", "cls", { type: "number" }),
      fld("번호", "num", { type: "number" }),
      h(
        "label",
        { class: "fld" },
        h("span", {}, "등급 척도"),
        h(
          "select",
          { onchange: (e) => {
            m.scale = +e.target.value || "";
            m.edited.scale = true;
            invalidate();
            updateFilename();
          } },
          h("option", { value: "", selected: !m.scale }, "미상"),
          h("option", { value: 5, selected: +m.scale === 5 }, "5등급제"),
          h("option", { value: 9, selected: +m.scale === 9 }, "9등급제")
        )
      ),
      fld("평균 등급", "avg", { type: "number", step: "0.01" }),
      fld("진로(희망분야)", "career"),
      fld("계열(직접 입력)", "field", { placeholder: "예: 사회계열" })
    ),
    h(
      "div",
      { class: "sub-grades" },
      h("span", { class: "muted small" }, `반영 ${sub.credits || 0}학점 ·`),
      ["국", "영", "수", "사", "과"].map((k) => h("span", { class: "pill" }, `${k} ${sub[k] ?? "-"}`)),
      a.info.careers.length > 1 ? h("span", { class: "muted small" }, `학년별 진로: ${a.info.careers.map((c) => c || "(빈칸)").join(" → ")}`) : null
    ),
    h(
      "div",
      { class: "fn-row" },
      h("span", { class: "muted small" }, "저장될 파일명"),
      fnEl,
      h("button", { class: "btn ghost small", onclick: () => {
        state.usedCodes.delete(rec.code);
        rec.code = randomCode(5, state.usedCodes);
        invalidate();
        renderAll();
      } }, "코드 다시 만들기")
    )
  ));
  if (rec.residual?.length) {
    const left = rec.residual.filter((r2) => !r2.handled).length;
    main.append(h(
      "div",
      { class: "card res-panel" },
      h(
        "div",
        { class: "res-head" },
        h("strong", {}, `재검사에서 익명화되지 않은 항목 ${rec.residual.length}개`),
        h("span", { class: "muted small" }, left ? `남은 ${left}개 · 번호를 누르면 해당 위치로 이동합니다` : "모두 조치했습니다. ‘다시 익명화 실행’을 누르세요."),
        h("span", { class: "spacer" }),
        h("button", { class: "link", onclick: () => showResults() }, "전체 결과 보기")
      ),
      h("div", { class: "res-list" }, rec.residual.map((r2) => residualRow(rec, r2, { inDialog: false })))
    ));
  }
  const body = h("div", { class: "review" });
  const pagesCol = h("div", { class: "pages" });
  const itemsCol = h("div", { class: "items" });
  body.append(pagesCol, itemsCol);
  main.append(body);
  const r = renderPages(rec);
  r.pages.forEach((p, pi) => {
    const pw = a.pages[pi].width;
    const wrap = h("div", { class: "page" });
    const img = h("img", { src: p.url, alt: `${pi + 1}쪽`, draggable: false });
    const layer = h("div", { class: "layer" });
    wrap.append(img, layer, h("div", { class: "pno" }, `${pi + 1} / ${r.pages.length}`));
    pagesCol.append(wrap);
    const pct = (v) => v / pw * 100 + "%";
    const ph = a.pages[pi].height;
    for (const it of a.items.filter((i2) => i2.page === pi)) {
      const on = it.on && state.catOn[it.cat];
      const box = h("div", {
        class: "box" + (on ? "" : " off"),
        "data-cat": it.cat,
        title: `${CAT[it.cat].label}: ${it.text}${it.note ? " (" + it.note + ")" : ""}
클릭하면 ${on ? "제외" : "포함"}`,
        style: `left:${pct(it.rect[0] - 1)};top:${(it.rect[1] - 1) / ph * 100}%;width:${pct(it.rect[2] - it.rect[0] + 2)};height:${(it.rect[3] - it.rect[1] + 2) / ph * 100}%;--c:${CAT_COLOR[it.cat]}`,
        onclick: (e) => {
          e.stopPropagation();
          if (!state.catOn[it.cat]) {
            state.catOn[it.cat] = true;
            it.on = true;
            renderSidebar();
          } else it.on = !it.on;
          invalidate();
          renderMain();
        }
      });
      if (on && it.cat !== "image") {
        const mode = state.catModes[it.cat];
        box.dataset.mode = mode === "code" ? rec.code : mode === "circle" ? "○○" : "";
      }
      layer.append(box);
    }
    for (const res of (rec.residual || []).filter((x3) => x3.page === pi)) {
      const rr = res.rect || [24, 40 + res.no % 10 * 14, pw - 24, 52 + res.no % 10 * 14];
      layer.append(h("div", {
        class: "resbox" + (res.handled ? " done" : "") + (res.rect ? "" : " norect"),
        "data-no": res.no,
        title: `${circled(res.no)} ${res.why}: ${res.match}${res.rect ? "\n클릭하면 이 위치를 지울 영역에 추가" : "\n줄바꿈에 걸쳐 있어 위치를 특정하지 못했습니다"}`,
        style: `left:${pct(rr[0] - 2)};top:${(rr[1] - 2) / ph * 100}%;width:${pct(rr[2] - rr[0] + 4)};height:${(rr[3] - rr[1] + 4) / ph * 100}%`,
        onclick: (e) => {
          e.stopPropagation();
          if (res.rect && !res.handled) fixResidual(rec, res, "region", false);
        }
      }, h("span", { class: "resnum" }, circled(res.no))));
    }
    enableDrag(layer, rec, pi, pw, ph);
  });
  itemsCol.append(h(
    "div",
    { class: "items-head" },
    h("strong", {}, "지울 항목"),
    h("span", { class: "muted small" }, "페이지에서 드래그하면 영역을 직접 추가합니다")
  ));
  const groups = {};
  for (const it of a.items) (groups[it.cat] ||= []).push(it);
  for (const c of CATEGORIES) {
    const list = groups[c.key];
    if (!list) continue;
    const catOff = !state.catOn[c.key];
    const uniq = /* @__PURE__ */ new Map();
    for (const it of list) {
      const k = it.text + (it.manual ? "#" + it.id : "");
      (uniq.get(k) || uniq.set(k, []).get(k)).push(it);
    }
    const sec = h(
      "details",
      { class: "grp" + (catOff ? " catoff" : ""), open: !catOff && c.key !== "printinfo" && c.key !== "classno" },
      h(
        "summary",
        {},
        h("span", { class: "dot", style: `background:${CAT_COLOR[c.key]}` }),
        c.label,
        h("span", { class: "muted small" }, ` ${list.filter((i2) => i2.on).length}/${list.length}`),
        catOff ? h("span", { class: "chip" }, "꺼짐") : h("span", { class: "chip" }, MODE_LABEL[state.catModes[c.key]])
      )
    );
    for (const [text, its] of uniq) {
      const allOn = its.every((i2) => i2.on);
      sec.append(h(
        "div",
        { class: "irow" },
        h(
          "label",
          {},
          h("input", { type: "checkbox", checked: allOn, disabled: catOff, onchange: (e) => {
            its.forEach((i2) => i2.on = e.target.checked);
            invalidate();
            renderMain();
          } }),
          h(
            "span",
            { class: "itext" },
            text,
            its.length > 1 ? h("span", { class: "muted small" }, ` \xD7${its.length}`) : null,
            its[0].note ? h("span", { class: "muted small" }, ` · ${its[0].note}`) : null,
            h("span", { class: "muted small" }, ` · ${[...new Set(its.map((i2) => i2.page + 1))].join(",")}쪽`)
          )
        ),
        !its[0].manual && c.key !== "image" && c.key !== "custom" && text.replace(/\s/g, "").length >= 2 && !/^[\d\s.:/년월일-]+$/.test(text) ? h("button", { class: "link", title: "모든 파일에서 이 단어를 찾아 지웁니다", onclick: () => {
          addTerm(text);
        } }, "단어 등록") : null,
        its[0].manual ? h("button", { class: "link", onclick: () => {
          rec.manual = rec.manual.filter((x3) => !its.includes(x3));
          a.items = a.items.filter((x3) => !its.includes(x3));
          invalidate();
          renderMain();
        } }, "삭제") : null
      ));
    }
    itemsCol.append(sec);
  }
}
function enableDrag(layer, rec, pi, pw, ph) {
  let start = null, ghost = null;
  layer.addEventListener("pointerdown", (e) => {
    if (e.target !== layer) return;
    const r = layer.getBoundingClientRect();
    start = { x: e.clientX - r.left, y: e.clientY - r.top, r };
    ghost = h("div", { class: "dragbox" });
    layer.append(ghost);
    layer.setPointerCapture(e.pointerId);
  });
  layer.addEventListener("pointermove", (e) => {
    if (!start) return;
    const x3 = e.clientX - start.r.left, y = e.clientY - start.r.top;
    Object.assign(ghost.style, { left: Math.min(x3, start.x) + "px", top: Math.min(y, start.y) + "px", width: Math.abs(x3 - start.x) + "px", height: Math.abs(y - start.y) + "px" });
  });
  layer.addEventListener("pointerup", (e) => {
    if (!start) return;
    const x3 = e.clientX - start.r.left, y = e.clientY - start.r.top;
    const sx = pw / start.r.width, sy = ph / start.r.height;
    const rect = [Math.min(x3, start.x) * sx, Math.min(y, start.y) * sy, Math.max(x3, start.x) * sx, Math.max(y, start.y) * sy];
    ghost.remove();
    start = null;
    if (rect[2] - rect[0] < 4 || rect[3] - rect[1] < 4) return;
    const it = { id: "m" + Date.now(), cat: "custom", page: pi, rect, size: Math.min(10, rect[3] - rect[1]), text: "직접 지정 영역", on: true, manual: true };
    rec.manual.push(it);
    rec.analysis.items.push(it);
    if (!state.catOn.custom) state.catOn.custom = true;
    invalidate();
    renderAll();
  });
}
function addTerm(t) {
  const w = t.trim();
  if (!w || state.customTerms.includes(w)) return;
  state.customTerms.push(w);
  $("#terms").value = state.customTerms.join("\n");
  toast(`'${w}'을(를) 등록 단어에 추가했습니다. 모든 파일에서 다시 찾습니다.`);
  reanalyzeAll();
}
function removeFile(rec) {
  state.files = state.files.filter((f) => f !== rec);
  state.usedCodes.delete(rec.code);
  rec.render?.pages.forEach((p) => URL.revokeObjectURL(p.url));
  rec.bytes = null;
  state.current = state.files[0]?.id || null;
  state.exported = null;
  renderAll();
}
function gotoNext() {
  const next = state.files.find((f) => !f.reviewed && !f.error);
  if (next) {
    state.current = next.id;
    renderAll();
    $("#main").scrollTop = 0;
  }
}
function outName(rec) {
  const m = rec.meta;
  const avg = m.avg === "" || m.avg == null ? null : +m.avg;
  return buildFileName({ grade: m.grade, scale: m.scale, avg: isFinite(avg) ? avg : null, career: m.career, code: rec.code });
}
function renderExportBar() {
  const bar = $("#exportBar");
  bar.replaceChildren();
  const ok = state.files.filter((f) => !f.error);
  const allReviewed = ok.length > 0 && ok.every((f) => f.reviewed);
  const processed = ok.length > 0 && ok.every((f) => f.result);
  const blocked = ok.filter((f) => f.result && !f.result.verify.ok && !f.override);
  bar.append(h("button", {
    class: "btn primary",
    disabled: !allReviewed,
    title: allReviewed ? "검토한 내용대로 개인정보를 지운 새 PDF를 만들고, 남은 정보가 없는지 다시 검사합니다 (원본 PDF는 바뀌지 않음)" : "모든 파일을 검토 완료로 표시해야 실행할 수 있습니다",
    onclick: processAll
  }, processed ? "다시 익명화 실행" : "익명화 실행 및 재검사"));
  if (!allReviewed && ok.length) bar.prepend(h("span", { class: "muted small" }, `검토 남음 ${ok.filter((f) => !f.reviewed).length}개`));
  if (processed) {
    if (blocked.length) bar.prepend(h("button", { class: "link bad-text", onclick: () => showResults() }, `확인 필요 ${blocked.length}개 파일 · 항목 ${blocked.reduce((n, f) => n + (f.residual || []).length, 0)}개`));
    else bar.prepend(h("button", { class: "link", onclick: () => showResults() }, "재검사 결과"));
    bar.append(
      h("button", { class: "btn", disabled: !!blocked.length, onclick: saveZip }, "① PDF 묶음(zip)"),
      h("button", { class: "btn", onclick: saveMap }, "② 대응표 엑셀"),
      h("button", { class: "btn", onclick: saveList }, "③ 분석용 목록 엑셀")
    );
  }
}
async function processAll() {
  busy(true, "익명화하는 중…");
  const settings = { catModes: state.catModes, catOn: state.catOn, customTerms: state.customTerms, teachers: state.teachers };
  for (const f of state.files) {
    if (f.error) continue;
    $("#busyText").textContent = `익명화하는 중… ${f.name}`;
    await tick();
    try {
      const s = { ...settings, code: f.code, watermark: state.watermark ? `${state.watermark} · ${f.code}` : "" };
      const out = engine.redact(f.bytes, f.analysis, s);
      const verify = engine.verify(out.bytes, f.analysis, s);
      if (out.missingGlyphs.length) verify.problems.push(`워터마크에 넣을 수 없는 글자: ${out.missingGlyphs.join("")}`);
      f.result = { bytes: out.bytes, verify, name: outName(f) };
    } catch (e) {
      f.result = { bytes: null, verify: { ok: false, problems: ["처리 중 오류: " + (e.message || e)], residual: [] }, name: outName(f) };
    }
    f.override = false;
    f.lastRun = { name: f.result.name, verify: f.result.verify };
    f.residual = f.result.verify.residual.map((r) => ({ ...r, handled: null }));
  }
  busy(false);
  showResults();
  renderAll();
}
function circled(n) {
  if (n >= 1 && n <= 20) return String.fromCharCode(9312 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCharCode(12881 + n - 21);
  if (n >= 36 && n <= 50) return String.fromCharCode(12977 + n - 36);
  return `(${n})`;
}
function residualRow(f, r, { inDialog }) {
  const handled = r.handled;
  const jump = () => jumpTo(f, r);
  return h(
    "div",
    { class: "res" + (handled ? " done" : "") },
    h(
      "button",
      { class: "res-main", title: "눌러서 해당 페이지로 이동", onclick: jump },
      h("span", { class: "res-no" }, circled(r.no)),
      h(
        "span",
        { class: "res-body" },
        h("span", { class: "res-meta" }, h("b", {}, `${r.page + 1}쪽`), ` · ${r.why}`),
        h("span", { class: "res-ctx" }, r.before ? "…" + r.before : "", h("mark", {}, r.match), r.after ? r.after + "…" : "")
      )
    ),
    h(
      "span",
      { class: "res-act" },
      handled ? h("span", { class: "chip good" }, handled) : [
        r.rect ? h("button", { class: "link", onclick: () => fixResidual(f, r, "region", inDialog) }, "이 위치 지우기") : null,
        r.kind === "text" ? h("button", { class: "link", title: "모든 파일에서 이 단어를 찾아 지웁니다", onclick: () => fixResidual(f, r, "term", inDialog) }, "단어 등록") : null
      ]
    )
  );
}
function fixResidual(f, r, how, inDialog) {
  if (how === "region") {
    const pad = 0.6;
    const it = { id: "m" + Date.now() + r.no, cat: "custom", page: r.page, rect: [r.rect[0] - pad, r.rect[1] - pad, r.rect[2] + pad, r.rect[3] + pad], size: Math.min(10, r.rect[3] - r.rect[1]), text: `재검사 ${circled(r.no)} ${r.match}`, on: true, manual: true };
    f.manual.push(it);
    f.analysis.items.push(it);
    state.catOn.custom = true;
    r.handled = "지울 영역에 추가됨";
    invalidate();
    renderAll();
    toast("지울 영역에 추가했습니다. 다 고친 뒤 '다시 익명화 실행'을 누르세요.");
  } else {
    r.handled = "단어 등록됨";
    for (const g of state.files) for (const x3 of g.residual || []) if (x3.kind === "text" && x3.match.replace(/\s/g, "") === r.match.replace(/\s/g, "")) x3.handled = "단어 등록됨";
    addTerm(r.match.replace(/\s+/g, " ").trim());
  }
  if (inDialog) showResults(true);
}
function showResults(keepOpen) {
  const dlg = $("#resultDlg");
  const body = $("#resultBody");
  body.replaceChildren();
  const runs = state.files.filter((f) => f.lastRun);
  const totalRes = runs.reduce((n, f) => n + (f.residual || []).length, 0);
  const passed = runs.filter((f) => f.lastRun.verify.ok).length;
  body.append(h(
    "div",
    { class: "res-summary" },
    h("div", {}, h("span", { class: "big" }, runs.length), h("span", {}, "개 파일")),
    h("div", { class: "good-text" }, h("span", { class: "big" }, passed), h("span", {}, "통과")),
    h("div", { class: runs.length - passed ? "bad-text" : "" }, h("span", { class: "big" }, runs.length - passed), h("span", {}, "확인 필요")),
    h("div", { class: totalRes ? "bad-text" : "" }, h("span", { class: "big" }, totalRes), h("span", {}, "익명화되지 않은 항목"))
  ));
  if (runs.some((f) => !f.result)) body.append(h("div", { class: "card warn small" }, "고친 내용이 있습니다. 모두 고친 뒤 위쪽 막대의 ‘다시 익명화 실행’을 눌러야 결과에 반영됩니다."));
  for (const f of runs) {
    const v = f.lastRun.verify, res = f.residual || [];
    const outdated = !f.result;
    const sec = h(
      "section",
      { class: "res-file" },
      h(
        "div",
        { class: "res-head" },
        h("span", { class: "res-fname" }, h("code", {}, f.lastRun.name), h("span", { class: "muted small" }, `원본: ${f.name}`)),
        v.ok ? h("span", { class: "chip good" }, "통과") : h("span", { class: "chip bad" }, res.length ? `항목 ${res.length}개` : "경고"),
        outdated ? h("span", { class: "chip warn" }, "수정됨 · 다시 실행 필요") : null,
        h("span", { class: "spacer" }),
        f.result?.bytes ? h("button", { class: "link", onclick: () => preview(f) }, "결과 보기") : null,
        !v.ok && f.result ? h("label", { class: "small override" }, h("input", { type: "checkbox", checked: f.override, onchange: (e) => {
          f.override = e.target.checked;
          renderAll();
          showResults(true);
        } }), " 문제없음 확인(저장 허용)") : null
      )
    );
    for (const p of v.problems.filter((p2) => !/^익명화되지 않은 항목/.test(p2))) sec.append(h("div", { class: "small bad-text" }, "· " + p));
    if (res.length) sec.append(h("div", { class: "res-list" }, res.map((r) => residualRow(f, r, { inDialog: true }))));
    else if (v.ok) sec.append(h("div", { class: "small muted" }, "지운 단어·이미지·문서 정보가 남아 있지 않습니다."));
    body.append(sec);
  }
  if (!dlg.open) dlg.showModal();
}
function jumpTo(f, r) {
  $("#resultDlg").close();
  state.current = f.id;
  renderAll();
  requestAnimationFrame(() => {
    const page = document.querySelectorAll("#main .page")[r.page];
    if (!page) return;
    const mark = page.querySelector(`.resbox[data-no="${r.no}"]`);
    (mark || page).scrollIntoView({ behavior: "smooth", block: "center" });
    const target = mark || page;
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
  });
}
function preview(f) {
  if (!f.result?.bytes) return;
  const doc = mupdf.Document.openDocument(f.result.bytes, "application/pdf");
  const box = $("#previewBody");
  box.replaceChildren();
  for (let i2 = 0; i2 < doc.countPages(); i2++) {
    const pix = doc.loadPage(i2).toPixmap(mupdf.Matrix.scale(1.3, 1.3), mupdf.ColorSpace.DeviceRGB, false, true);
    const url = URL.createObjectURL(new Blob([pix.asPNG()], { type: "image/png" }));
    box.append(h("img", { src: url, alt: `${i2 + 1}쪽`, onload: (e) => setTimeout(() => URL.revokeObjectURL(url), 1e3) }));
  }
  $("#previewTitle").textContent = f.result.name;
  $("#previewDlg").showModal();
}
function stamp() {
  const d = /* @__PURE__ */ new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4e3);
}
function saveZip() {
  const files = {};
  for (const f of state.files) {
    if (!f.result?.bytes) continue;
    let n = f.result.name;
    while (files[n]) n = n.replace(/\.pdf$/, "_2.pdf");
    files[n] = [f.result.bytes, { level: 0 }];
  }
  download(zipSync(files), `익명화_학생부_${stamp()}.zip`, "application/zip");
}
function saveMap() {
  const header = ["식별코드", "학년도", "학년", "반", "번호"];
  if (state.nameInMap) header.push("성명");
  header.push("결과 파일명", "처리일시");
  const now = (/* @__PURE__ */ new Date()).toLocaleString("ko-KR");
  const rows = state.files.filter((f) => f.result).map((f) => {
    const m = f.meta;
    const r = [f.code, num(m.schoolYear), num(m.grade), num(m.cls), num(m.num)];
    if (state.nameInMap) r.push(m.name || "");
    r.push(f.result.name, now);
    return r;
  });
  download(
    buildXlsx([{ name: "대응표", header, rows, widths: [12, 9, 7, 7, 7, ...state.nameInMap ? [10] : [], 40, 22] }]),
    `대응표_${stamp()}.xlsx`,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  $("#lockDlg").showModal();
}
function saveList() {
  const header = ["결과 파일명", "식별코드", "학년", "등급 척도", "평균 등급(국영수사과)", "국어", "영어", "수학", "사회", "과학", "반영 학점", "진로(최근)", "학년별 진로", "계열", "재검사", "미처리 항목 수"];
  const rows = state.files.filter((f) => f.result).map((f) => {
    const m = f.meta, s = m.sub;
    return [
      f.result.name,
      f.code,
      num(m.grade),
      m.scale ? `${m.scale}등급제` : "",
      num(m.avg),
      s["국"],
      s["영"],
      s["수"],
      s["사"],
      s["과"],
      s.credits,
      m.career,
      f.analysis.info.careers.map((c) => c || "(빈칸)").join(" → "),
      m.field,
      f.result.verify.ok ? "통과" : f.override ? "경고 확인" : "경고",
      (f.result.verify.residual || []).length
    ];
  });
  download(
    buildXlsx([{ name: "분석목록", header, rows, widths: [40, 10, 6, 10, 12, 7, 7, 7, 7, 7, 9, 18, 30, 14, 10, 12] }]),
    `분석목록_${stamp()}.xlsx`,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}
var num = (v) => v === "" || v == null || !isFinite(+v) ? v ?? "" : +v;
function busy(on, text = "") {
  $("#busy").hidden = !on;
  $("#busyText").textContent = text;
}
function toast(t) {
  const el = $("#toast");
  el.textContent = t;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 3200);
}
var tick = () => new Promise((r) => setTimeout(r, 10));
var splitList = (s) => [...new Set(s.split(/[\n,]/).map((x3) => x3.trim()).filter(Boolean))];
function bind() {
  const drop = $("#drop"), input = $("#fileInput");
  drop.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    addFiles(input.files);
    input.value = "";
  });
  for (const el of [document.body]) {
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
    el.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget) drop.classList.remove("over");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("over");
      addFiles(e.dataTransfer.files);
    });
  }
  const same = (a, b) => a.length === b.length && a.every((v, i2) => v === b[i2]);
  $("#terms").addEventListener("change", (e) => {
    const v = splitList(e.target.value);
    if (same(v, state.customTerms)) return;
    state.customTerms = v;
    reanalyzeAll();
  });
  $("#teachers").addEventListener("change", (e) => {
    const v = splitList(e.target.value);
    if (same(v, state.teachers)) return;
    state.teachers = v;
    reanalyzeAll();
  });
  $("#optKH").addEventListener("change", (e) => {
    state.includeKH = e.target.checked;
    for (const f of state.files) if (f.analysis) {
      const s = engine.computeAverage(f.analysis.info, { includeKoreanHistory: state.includeKH });
      f.meta.sub = s;
      if (!f.meta.edited.avg) f.meta.avg = s.avg ?? "";
    }
    invalidate();
    renderMain();
  });
  $("#optSplit").addEventListener("change", (e) => {
    state.autoSplit = e.target.checked;
    toast(e.target.checked ? "이후에 넣는 파일부터 학생별로 나눕니다." : "이후에 넣는 파일은 나누지 않고 한 파일로 처리합니다.");
  });
  $("#optName").addEventListener("change", (e) => {
    state.nameInMap = e.target.checked;
  });
  $("#optWm").addEventListener("input", (e) => {
    state.watermark = e.target.value.trim();
    invalidate();
  });
  $("#clearAll").addEventListener("click", () => {
    if (state.files.length && !confirm("불러온 파일과 결과를 모두 지웁니다. 계속할까요?")) return;
    for (const f of [...state.files]) removeFile(f);
    state.usedCodes.clear();
    renderAll();
  });
  document.querySelectorAll("dialog [data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
  window.addEventListener("beforeunload", (e) => {
    if (state.files.length) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}
bind();
renderAll();
$("#boot").remove();
