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
  watermark: APP_CONF.watermark,
  usedCodes: /* @__PURE__ */ new Set(),
  step: 1,
  saved: {},
  // 3단계에서 저장한 것
  openGroups: /* @__PURE__ */ new Set(),
  openInfo: false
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
          splitMsgs.push(`${f.name}에서 학생 ${parts.length}명`);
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
  state.saved = {};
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
    state.saved = {};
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
  renderSteps();
  renderPrepare();
  renderFiles();
  renderMain();
  renderResults();
}
const okFiles = () => state.files.filter((f) => !f.error);
const allReviewed = () => okFiles().length > 0 && okFiles().every((f) => f.reviewed);
const processed = () => okFiles().length > 0 && okFiles().every((f) => f.result);
const fileTitle = (f) => f.split ? `학생 ${f.split.idx}` : f.name.replace(/\.pdf$/i, "");
const ic = (n) => h("i", { class: "ic ic-" + n });
/* 화면은 준비(1) → 검토(2) → 재검사와 저장(3) 세 단계 */
function goStep(n) {
  if (n > 1 && !state.files.length) return toast("먼저 학생부 PDF를 넣어 주세요.");
  state.step = n;
  renderAll();
  window.scrollTo(0, 0);
}
function renderSteps() {
  const done = [state.files.length > 0, allReviewed(), processed() && !blockedFiles().length];
  $("#steps").replaceChildren(...["준비", "검토", "재검사와 저장"].map((t, i) => h("button", {
    class: "step" + (done[i] ? " done" : ""),
    "aria-current": state.step === i + 1 ? "step" : null,
    onclick: () => goStep(i + 1)
  }, done[i] && state.step !== i + 1 ? ic("ok") : h("b", {}, i + 1), t)));
  for (let i = 1; i <= 3; i++) $("#s" + i).hidden = state.step !== i;
  document.body.dataset.step = state.step;
}
/* ---------- 1단계: 준비 ---------- */
function renderPrepare() {
  const on = CATEGORIES.filter((c) => state.catOn[c.key]);
  $("#catCount").textContent = `지울 항목 ${on.length}가지`;
  $("#catNames").textContent = on.slice(0, 4).map((c) => c.label.replace(/\(.*\)/, "")).join(", ") + (on.length > 4 ? " 등을 지웁니다" : "");
  const go = $("#toReview");
  go.hidden = !state.files.length;
  go.replaceChildren(state.files.some((f) => f.reviewed) ? "검토 이어서 하기" : "검토 시작하기", ic("next"));
  const names = state.files.some((f) => f.split) ? `학생 ${state.files.length}명` : `파일 ${state.files.length}개`;
  const drop = $("#drop");
  drop.classList.toggle("has", state.files.length > 0);
  $("#dropText").replaceChildren(...state.files.length ? [h("b", {}, `${names}${state.files.some((f) => f.split) ? "을" : "를"} 넣었습니다`), "더 넣으려면 여기에 놓거나 누르세요."] : [h("b", {}, "학생부 PDF를 여기에 놓으세요"), "눌러서 골라도 됩니다. 여러 개를 한꺼번에 넣을 수 있습니다."]);
  const cats = $("#catTable");
  cats.replaceChildren();
  for (const c of CATEGORIES) {
    const sel = c.modes.length < 2 ? h("span", { class: "muted small" }, MODE_LABEL[c.mode]) : h(
      "select",
      { "aria-label": `${c.label} 표시 방식`, onchange: (e) => {
        state.catModes[c.key] = e.target.value;
        invalidate();
      } },
      c.modes.map((m) => h("option", { value: m, selected: state.catModes[c.key] === m }, MODE_LABEL[m]))
    );
    cats.append(h(
      "div",
      { class: "catrow" },
      h("label", {}, h("input", { type: "checkbox", checked: state.catOn[c.key], onchange: (e) => {
        state.catOn[c.key] = e.target.checked;
        invalidate();
        const n = CATEGORIES.filter((x) => state.catOn[x.key]);
        $("#catCount").textContent = `지울 항목 ${n.length}가지`;
      } }), h("span", { class: "dot", style: `background:${CAT_COLOR[c.key]}` }), c.label),
      sel
    ));
  }
}
/* ---------- 2단계: 검토 ---------- */
function renderFiles() {
  $("#fileCount").textContent = `${state.files.some((f) => f.split) ? "학생" : "파일"} ${state.files.length}${state.files.some((f) => f.split) ? "명" : "개"}`;
  $("#fileDone").textContent = `${state.files.filter((f) => f.reviewed).length}${state.files.some((f) => f.split) ? "명" : "개"} 마침`;
  const many = new Set(state.files.map((f) => f.split?.orig || f.name)).size > 1;
  $("#fileList").replaceChildren(...state.files.map((f) => {
    const cur = state.current === f.id;
    const nres = (f.residual || []).filter((r) => !r.handled).length;
    const warn = f.analysis?.warnings.length;
    const note = f.error ? "읽지 못함" : nres ? `남은 항목 ${nres}개` : warn ? "확인할 점 있음" : f.reviewed ? "검토 마침" : cur ? "지금 보는 중" : "";
    return h(
      "button",
      { class: "file", "aria-current": cur ? "true" : null, onclick: () => {
        state.current = f.id;
        renderAll();
        scrollReview();
      } },
      h("span", { class: "fname" }, h("b", {}, fileTitle(f)),
        h("span", { class: f.error || nres || warn ? "bad-text" : "" }, [f.analysis ? `${f.analysis.pages.length}쪽` : "", note].filter(Boolean).join(", ")),
        f.split && many ? h("span", {}, f.split.orig) : null),
      f.reviewed ? ic("ok") : null
    );
  }));
}
function scrollReview() { $("#pagesCol").scrollTop = 0; }
function invalidate() {
  for (const f of state.files) f.result = null;
  state.saved = {};
  renderSteps();
  renderResults();
}
function currentRec() {
  return state.files.find((f) => f.id === state.current);
}
function renderMain() {
  const pagesCol = $("#pagesCol"), itemsCol = $("#itemsCol"), foot = $("#reviewFoot");
  const keep = [pagesCol.scrollTop, itemsCol.scrollTop];
  const rec = currentRec();
  pagesCol.replaceChildren();
  itemsCol.replaceChildren();
  foot.replaceChildren();
  if (!rec) return;
  const headRow = h("div", { class: "rhead" },
    h("h2", {}, fileTitle(rec)),
    h("button", { class: "pillb", onclick: () => removeFile(rec) }, "목록에서 빼기"));
  pagesCol.append(headRow);
  if (rec.error) {
    pagesCol.append(h("div", { class: "card bad" }, rec.error));
    return;
  }
  const a = rec.analysis, m = rec.meta;
  if (rec.split) {
    const sp = rec.split;
    pagesCol.append(h("div", { class: "card" },
      h("strong", {}, `${sp.orig}의 ${sp.from}~${sp.to}쪽`),
      h("span", { class: "muted" }, ` (${sp.total}명 중 ${sp.idx}번째)`),
      sp.warn.map((w) => h("div", { class: "bad-text" }, ic("warn"), " " + w)),
      h("div", { class: "muted small" }, "첫 쪽이 이 학생의 표지이고, 마지막 쪽 뒤에 다른 학생이 이어지지 않는지 확인하세요.")));
  }
  for (const w of a.warnings) pagesCol.append(h("div", { class: "card warn" }, ic("warn"), h("span", {}, w)));
  if (rec.residual?.length) {
    const left = rec.residual.filter((r2) => !r2.handled).length;
    pagesCol.append(h(
      "div",
      { class: "card bad" },
      h("strong", {}, `재검사에서 남은 항목 ${rec.residual.length}개`),
      h("div", { class: "muted small" }, left ? `아직 ${left}개가 남았습니다. 번호를 누르면 그 자리로 갑니다.` : "모두 조치했습니다. 3단계에서 다시 실행하세요."),
      h("div", { class: "res-list" }, rec.residual.map((r2) => residualRow(rec, r2)))
    ));
  }
  const r = renderPages(rec);
  r.pages.forEach((p, pi) => {
    const pw = a.pages[pi].width;
    const wrap = h("div", { class: "page" });
    const img = h("img", { src: p.url, alt: `${pi + 1}쪽`, width: p.w, height: p.h, draggable: false });
    const layer = h("div", { class: "layer" });
    wrap.append(img, layer, h("div", { class: "pno" }, `${pi + 1} / ${r.pages.length}쪽`));
    pagesCol.append(wrap);
    const pct = (v) => v / pw * 100 + "%";
    const ph = a.pages[pi].height;
    for (const it of a.items.filter((i2) => i2.page === pi)) {
      const on = it.on && state.catOn[it.cat];
      const box = h("div", {
        class: "box" + (on ? "" : " off"),
        "data-cat": it.cat,
        title: `${CAT[it.cat].label}: ${it.text}${it.note ? " (" + it.note + ")" : ""}
누르면 ${on ? "지울 곳에서 뺍니다" : "다시 지울 곳에 넣습니다"}`,
        style: `left:${pct(it.rect[0] - 1)};top:${(it.rect[1] - 1) / ph * 100}%;width:${pct(it.rect[2] - it.rect[0] + 2)};height:${(it.rect[3] - it.rect[1] + 2) / ph * 100}%;--c:${CAT_COLOR[it.cat]}`,
        onclick: (e) => {
          e.stopPropagation();
          if (!state.catOn[it.cat]) {
            state.catOn[it.cat] = true;
            it.on = true;
          } else it.on = !it.on;
          invalidate();
          renderAll();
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
        title: `${circled(res.no)} ${res.why}: ${res.match}${res.rect ? "\n누르면 이 위치를 지울 곳에 넣습니다" : "\n줄바꿈에 걸쳐 있어 위치를 특정하지 못했습니다"}`,
        style: `left:${pct(rr[0] - 2)};top:${(rr[1] - 2) / ph * 100}%;width:${pct(rr[2] - rr[0] + 4)};height:${(rr[3] - rr[1] + 4) / ph * 100}%`,
        onclick: (e) => {
          e.stopPropagation();
          if (res.rect && !res.handled) fixResidual(rec, res, "region");
        }
      }, h("span", { class: "resnum" }, circled(res.no))));
    }
    enableDrag(layer, rec, pi, pw, ph);
  });
  // 오른쪽: 지울 곳 목록과 저장될 정보
  const live = a.items.filter((i2) => i2.on && state.catOn[i2.cat]).length;
  itemsCol.append(h("div", { class: "rhead" }, h("h2", {}, `지울 곳 ${live}`),
    h("button", { class: "pillb", onclick: () => { $("#termInput").value = ""; $("#termDlg").showModal(); } }, ic("plus"), "단어 추가")));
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
    const nOn = list.filter((i2) => i2.on).length;
    const sec = h(
      "details",
      { class: "grp" + (catOff ? " catoff" : ""), open: state.openGroups.has(c.key), ontoggle: (e) => e.target.open ? state.openGroups.add(c.key) : state.openGroups.delete(c.key) },
      h(
        "summary",
        {},
        h("span", { class: "dot", style: `background:${CAT_COLOR[c.key]}` }),
        h("span", { class: "gname" }, c.label),
        h("span", { class: "muted small" }, catOff ? "끔" : nOn === list.length ? `${list.length}곳` : `${nOn} / ${list.length}곳`),
        ic("down")
      ),
      catOff ? h("p", { class: "muted small" }, "이 항목은 지우지 않도록 꺼져 있습니다. 1단계의 ‘지울 항목’에서 켤 수 있습니다.") : null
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
            h("span", { class: "muted small" }, [its.length > 1 ? `${its.length}곳` : "", its[0].note, `${[...new Set(its.map((i2) => i2.page + 1))].join(", ")}쪽`].filter(Boolean).join(", "))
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
  itemsCol.append(infoCard(rec));
  // 아래에 늘 보이는 다음 단추
  const next = state.files.find((f) => f !== rec && !f.reviewed && !f.error);
  const finish = () => {
    if (!rec.reviewed) rec.reviewed = true;
    if (next) {
      state.current = next.id;
      renderAll();
      scrollReview();
      $("#itemsCol").scrollTop = 0;
    } else processAll();
  };
  foot.append(h("button", { class: "big go", id: "nextBtn", onclick: finish }, ic("ok"),
    next ? (rec.reviewed ? "다음 볼 " : "검토 마치고 다음 ") + (next.split ? "학생" : "파일") : rec.reviewed ? "익명화하고 재검사" : "검토 마치고 익명화하기"));
  if (rec.reviewed) foot.append(h("button", { class: "link", onclick: () => {
    rec.reviewed = false;
    renderAll();
  } }, "검토 마침 표시 풀기"));
  [pagesCol.scrollTop, itemsCol.scrollTop] = keep;
}
/* 파일 이름과 엑셀에 들어갈 정보 */
function infoCard(rec) {
  const a = rec.analysis, m = rec.meta, sub = m.sub;
  const line1 = h("span"), line2 = h("span"), fnEl = h("code", { class: "fname-preview" });
  const update = () => {
    fnEl.textContent = outName(rec);
    line1.textContent = [m.grade ? `${m.grade}학년` : "학년 비어 있음", m.cls ? `${m.cls}반` : "", m.num ? `${m.num}번` : ""].filter(Boolean).join(" ") + `, 평균 등급 ${m.avg === "" ? "비어 있음" : m.avg}`;
    line2.textContent = m.career ? `진로 ${m.career}` : "진로 비어 있음";
  };
  const fld = (label, key, attrs = {}) => h(
    "label",
    { class: "fld" },
    h("span", {}, label),
    h("input", { value: m[key] ?? "", ...attrs, oninput: (e) => {
      m[key] = e.target.value;
      m.edited[key] = true;
      invalidate();
      update();
    } })
  );
  update();
  return h("details", { class: "grp infocard", open: state.openInfo, ontoggle: (e) => { state.openInfo = e.target.open; } },
    h("summary", {}, h("span", { class: "gname" }, h("b", {}, "저장될 정보"), line1, line2), ic("down")),
    h("div", { class: "info-grid" },
      fld("학년도", "schoolYear", { type: "number" }),
      fld("학년", "grade", { type: "number", min: 1, max: 3 }),
      fld("반", "cls", { type: "number" }),
      fld("번호", "num", { type: "number" }),
      h("label", { class: "fld" }, h("span", {}, "등급 척도"),
        h("select", { onchange: (e) => {
          m.scale = +e.target.value || "";
          m.edited.scale = true;
          invalidate();
          update();
        } },
        h("option", { value: "", selected: !m.scale }, "모름"),
        h("option", { value: 5, selected: +m.scale === 5 }, "5등급제"),
        h("option", { value: 9, selected: +m.scale === 9 }, "9등급제"))),
      fld("평균 등급", "avg", { type: "number", step: "0.01" }),
      fld("진로(희망분야)", "career"),
      fld("계열(직접 입력)", "field", { placeholder: "예: 사회계열" })),
    h("p", { class: "muted small" }, `등급 반영 ${sub.credits || 0}학점: ` + ["국", "영", "수", "사", "과"].map((k) => `${k} ${sub[k] ?? "없음"}`).join(", ")),
    a.info.careers.length > 1 ? h("p", { class: "muted small" }, `학년별 진로: ${a.info.careers.map((c) => c || "(빈칸)").join(", ")}`) : null,
    h("div", { class: "fld" }, h("span", {}, "저장될 파일 이름"), fnEl),
    h("button", { class: "pillb", onclick: () => {
      state.usedCodes.delete(rec.code);
      rec.code = randomCode(5, state.usedCodes);
      invalidate();
      renderAll();
    } }, "식별코드 다시 만들기"));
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
  if (!state.files.length) state.step = 1;
  state.saved = {};
  renderAll();
}
function outName(rec) {
  const m = rec.meta;
  const avg = m.avg === "" || m.avg == null ? null : +m.avg;
  return buildFileName({ grade: m.grade, scale: m.scale, avg: isFinite(avg) ? avg : null, career: m.career, code: rec.code });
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
  state.saved = {};
  goStep(3);
}
function circled(n) {
  if (n >= 1 && n <= 20) return String.fromCharCode(9312 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCharCode(12881 + n - 21);
  if (n >= 36 && n <= 50) return String.fromCharCode(12977 + n - 36);
  return `(${n})`;
}
function residualRow(f, r) {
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
        h("span", { class: "res-meta" }, h("b", {}, `${r.page + 1}쪽`), `, ${r.why}`),
        h("span", { class: "res-ctx" }, r.before ? "…" + r.before : "", h("mark", {}, r.match), r.after ? r.after + "…" : "")
      )
    ),
    h(
      "span",
      { class: "res-act" },
      handled ? h("span", {}, handled) : [
        r.rect ? h("button", { class: "link", onclick: () => fixResidual(f, r, "region") }, "이 위치 지우기") : null,
        r.kind === "text" ? h("button", { class: "link", title: "모든 파일에서 이 단어를 찾아 지웁니다", onclick: () => fixResidual(f, r, "term") }, "단어 등록") : null
      ]
    )
  );
}
function fixResidual(f, r, how) {
  if (how === "region") {
    const pad = 0.6;
    const it = { id: "m" + Date.now() + r.no, cat: "custom", page: r.page, rect: [r.rect[0] - pad, r.rect[1] - pad, r.rect[2] + pad, r.rect[3] + pad], size: Math.min(10, r.rect[3] - r.rect[1]), text: `재검사 ${circled(r.no)} ${r.match}`, on: true, manual: true };
    f.manual.push(it);
    f.analysis.items.push(it);
    state.catOn.custom = true;
    r.handled = "지울 영역에 추가됨";
    invalidate();
    renderAll();
    toast("지울 영역에 추가했습니다. 다 고친 뒤 3단계에서 ‘다시 익명화하기’를 누르세요.");
  } else {
    r.handled = "단어 등록됨";
    for (const g of state.files) for (const x3 of g.residual || []) if (x3.kind === "text" && x3.match.replace(/\s/g, "") === r.match.replace(/\s/g, "")) x3.handled = "단어 등록됨";
    addTerm(r.match.replace(/\s+/g, " ").trim());
  }
}
/* ---------- 3단계: 재검사와 저장 ---------- */
const blockedFiles = () => okFiles().filter((f) => f.result && !f.result.verify.ok && !f.override);
function renderResults() {
  const box = $("#s3body");
  box.replaceChildren();
  if (!state.files.length) return;
  const ready = allReviewed(), done = processed(), blocked = blockedFiles();
  const runs = state.files.filter((f) => f.lastRun);
  const left = okFiles().filter((f) => !f.reviewed).length;
  const side = h("div", { class: "s3side" }), list = h("div", { class: "s3list" });
  box.append(side, list);
  if (!done) {
    side.append(
      h("button", { class: "runtile", disabled: !ready, onclick: processAll }, ic("shield"),
        h("span", {}, h("b", {}, runs.length ? "다시 익명화하기" : "익명화하고 재검사"), h("small", {}, ready ? "원본 PDF는 바뀌지 않습니다" : `아직 검토할 ${state.files.some((f) => f.split) ? "학생" : "파일"}이 ${left}${state.files.some((f) => f.split) ? "명" : "개"} 있습니다`))),
      ready ? null : h("button", { class: "row", onclick: () => {
        state.current = okFiles().find((f) => !f.reviewed).id;
        goStep(2);
      } }, h("span", { class: "gname" }, "검토 이어서 하기"), ic("next")));
  } else {
    const save = (key, no, name, desc, fn, off) => h("button", { class: "savebtn" + (blocked.length || state.saved[key] ? "" : " go"), disabled: off, onclick: () => {
      fn();
      state.saved[key] = true;
      renderResults();
    } }, state.saved[key] ? ic("ok") : ic("download"), h("span", {}, h("b", {}, `${no} ${name}`), h("small", {}, off ? "남은 항목을 확인하면 켜집니다" : state.saved[key] ? "저장했습니다. 다시 누르면 한 번 더 저장합니다" : desc)));
    side.append(
      h("h2", {}, "저장하기"),
      save("zip", "①", "익명화한 PDF 묶음", "zip 파일 하나로 저장합니다", saveZip, blocked.length > 0),
      save("map", "②", "대응표 엑셀", "식별코드와 학생을 잇는 열쇠입니다. 암호를 거세요", saveMap),
      save("list", "③", "분석용 목록 엑셀", "등급과 진로만 모은 표입니다", saveList));
  }
  const totalRes = runs.reduce((n, f) => n + (f.residual || []).length, 0);
  const passed = runs.filter((f) => f.lastRun.verify.ok).length;
  if (!runs.length) {
    list.append(h("h2", {}, "재검사란"), h("p", { class: "muted" }, "지운 새 PDF를 만든 뒤 글자를 다시 뽑아, 지우기로 한 단어와 이미지, 문서 정보가 남았는지 확인합니다. 남은 항목이 있으면 번호와 쪽수로 알려 드립니다."));
    return;
  }
  list.append(h("div", { class: "rhead" }, h("h2", {}, runs.length === passed ? `${runs.length}개 모두 재검사를 통과했습니다` : `${runs.length}개 중 ${runs.length - passed}개를 확인해 주세요`),
    totalRes ? h("span", { class: "bad-text" }, `남은 항목 ${totalRes}개`) : null));
  if (runs.some((f) => !f.result)) list.append(h("div", { class: "card warn" }, ic("warn"), h("span", {}, "고친 내용이 있습니다. 다 고친 뒤 ‘다시 익명화하기’를 눌러야 결과에 반영됩니다.")));
  for (const f of runs) {
    const v = f.lastRun.verify, res = f.residual || [];
    const sec = h("section", { class: "card" + (v.ok ? "" : " bad") },
      h("div", { class: "res-head" },
        ic(v.ok ? "okc" : "warn"),
        h("span", { class: "gname" }, h("b", {}, f.lastRun.name), h("span", { class: "muted small" }, f.split ? `${f.split.orig}의 ${f.split.idx}번째 학생` : f.name)),
        h("span", { class: v.ok ? "good-text" : "bad-text" }, !f.result ? "다시 실행 필요" : v.ok ? "통과" : res.length ? `항목 ${res.length}개` : "확인 필요"),
        f.result?.bytes ? h("button", { class: "pillb", onclick: () => preview(f) }, ic("eye"), "결과 보기") : null));
    if (v.noText?.length) sec.append(h("div", { class: "notext" }, ic("warn"), h("div", {},
      h("b", {}, "글자가 없어 검사할 수 없음"),
      h("p", {}, `${v.problems.find((p2) => /글자가 없어/.test(p2)).replace(/에는 글자가 없어.*/, "")}에서 글자를 찾지 못했습니다. 스캔한 그림 PDF일 수 있습니다. 글자가 없으면 개인정보가 남아 있어도 찾을 수 없으니 “통과”가 아닙니다.`),
      f.result?.bytes ? h("p", {}, "‘결과 보기’로 그 쪽을 직접 확인하세요. 나이스에서 바로 출력한 PDF를 쓰면 이 경고는 나오지 않습니다.") : null)));
    for (const p of v.problems.filter((p2) => !/^익명화되지 않은 항목/.test(p2) && !/글자가 없어 검사할 수 없음$/.test(p2))) sec.append(h("p", { class: "bad-text" }, p));
    if (res.length) sec.append(h("div", { class: "res-list" }, res.map((r) => residualRow(f, r))));
    if (!v.ok && f.result) sec.append(h("label", { class: "opt" }, h("input", { type: "checkbox", checked: f.override, onchange: (e) => {
      f.override = e.target.checked;
      renderAll();
    } }), h("span", {}, "눈으로 확인했고 문제가 없으니 저장을 허용합니다")));
    list.append(sec);
  }
}
function jumpTo(f, r) {
  state.current = f.id;
  state.step = 2;
  renderAll();
  requestAnimationFrame(() => {
    const page = document.querySelectorAll("#pagesCol .page")[r.page];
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
  $("#toReview").addEventListener("click", () => goStep(2));
  $("#helpBtn").addEventListener("click", () => {
    $("#helpDlg").showModal();
    $("#helpBody").scrollTop = 0;
  });
  // 사용 방법의 목차: 누르면 그 장으로 옮겨 가고, 키보드 초점도 함께 옮긴다(주소창의 # 값은 바꾸지 않는다)
  $("#helpBody").addEventListener("click", (e) => {
    const a = e.target.closest("a[href^='#g-']");
    if (!a) return;
    e.preventDefault();
    const t = document.getElementById(a.getAttribute("href").slice(1));
    if (!t) return;
    t.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
    (t.querySelector("h3[tabindex]") || t).focus({ preventScroll: true });
  });
  $("#termForm").addEventListener("submit", () => addTerm($("#termInput").value));
  $("#themeBtn").addEventListener("click", () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* 저장이 막힌 브라우저 */ }
  });
  // 글을 쓰다가 곧바로 단추를 누르면 기다림 화면이 그 누름을 가로채므로 조금 뒤에 다시 찾는다
  const termsChanged = () => {
    invalidate();
    if (state.files.length) setTimeout(reanalyzeAll, 250);
  };
  $("#terms").addEventListener("change", (e) => {
    const v = splitList(e.target.value);
    if (same(v, state.customTerms)) return;
    state.customTerms = v;
    termsChanged();
  });
  $("#teachers").addEventListener("change", (e) => {
    const v = splitList(e.target.value);
    if (same(v, state.teachers)) return;
    state.teachers = v;
    termsChanged();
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
$("#appName").textContent = APP_CONF.name;
$("#ver").textContent = `v${APP_CONF.version} · ${APP_CONF.date}`;
$("#optWm").value = APP_CONF.watermark;
bind();
renderAll();
$("#boot").remove();
