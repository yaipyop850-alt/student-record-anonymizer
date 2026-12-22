// 브라우저(크롬)에서 전체 흐름 시험: node test/e2e.mjs  (먼저 npm test로 test/out 생성)
import { chromium } from "playwright-core"; import path from "path"; import fs from "fs";
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"], env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
const page = await (await browser.newContext({ viewport: { width: 1260, height: 900 }, acceptDownloads: true, deviceScaleFactor: 1 })).newPage();
const logs = []; page.on("pageerror", (e) => logs.push("ERR " + e.message)); page.on("console", (m) => { if (m.type() === "error") logs.push("CON " + m.text()); });
page.on("request", (r) => { if (!/^(data|blob|file):/.test(r.url())) logs.push("NET " + r.url()); });
const shots = process.env.SHOTS || "test/out";
await page.goto("file://" + path.resolve("dist/학생부_익명화.html"));
await page.waitForSelector("#boot", { state: "detached" });
await page.screenshot({ path: `${shots}/s_first.png` });
await page.setInputFiles("#fileInput", ["test/out/multi3.pdf", "test/out/addr2.pdf"]);
await page.waitForSelector("#toReview:not([hidden])", { timeout: 20000 }); await page.click("#toReview");
await page.waitForSelector(".page img", { timeout: 20000 }).catch(async () => { console.log("LOGS", logs.join("\n")); console.log(await page.evaluate(() => document.querySelector("#s2").innerText.slice(0, 500))); process.exit(1); }); await page.waitForTimeout(400);
await page.screenshot({ path: `${shots}/s_split.png` });
await page.click("#fileList .file:nth-child(2)"); await page.waitForTimeout(400);
await page.screenshot({ path: `${shots}/s_split2.png` });
const n = await page.locator("#fileList .file").count();
console.log("파일 목록:", n, "개 —", (await page.locator("#fileList .fname").allInnerTexts()).join(" | "));
for (let i = 0; i < n; i++) { await page.click("#nextBtn"); await page.waitForTimeout(250); }
await page.waitForSelector("#s3:not([hidden]) .res-head"); await page.waitForTimeout(300);
console.log("재검사:", await page.evaluate(() => document.querySelector(".s3list h2").innerText.replace(/\n/g, " ")));
await page.screenshot({ path: `${shots}/s_result.png` });
const [dl] = await Promise.all([page.waitForEvent("download"), page.click('.savebtn:has-text("①")')]);
const zp = `test/out/${dl.suggestedFilename()}`; await dl.saveAs(zp);
console.log("zip:", zp, fs.statSync(zp).size);
console.log(logs.join("\n") || "오류·외부 통신 없음");
await browser.close();
