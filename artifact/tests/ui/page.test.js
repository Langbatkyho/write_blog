// ART-3-AC1: kiểm tra trang bằng Chromium với `window.claude` giả. Không gọi
// Claude thật; kết quả runtime thật phải được nghiệm thu riêng trên claude.ai (AC4).
// Bỏ qua nếu máy không có Playwright.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createFakeDb } from "../js/fake_db.js";
import { ARTIFACT_DIR } from "../js/helpers.js";

const JSZIP_URL = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";

let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (_) {
  chromium = null;
}
const skip = chromium ? false : "Playwright không có trên máy này";
const SHOTS = process.env.ARTIFACT_UI_SHOTS || null;

let browser;
let workDir;
let pageUrl;
let bundle;
let buildInfo;
let jszipPath = null;

before(async () => {
  if (skip) return;
  workDir = mkdtempSync(join(tmpdir(), "artifact-ui-"));
  const out = join(workDir, "index.html");
  execFileSync(process.env.PYTHON || "python3", [join(ARTIFACT_DIR, "build_html.py"), "--out", out], { stdio: "pipe" });
  const body = readFileSync(out, "utf8");
  bundle = JSON.parse(body.match(/<script type="application\/json" id="bundle-data">([\s\S]*?)<\/script>/)[1]);
  buildInfo = JSON.parse(body.match(/<script type="application\/json" id="build-info">([\s\S]*?)<\/script>/)[1]);
  // JSZip được trang nạp từ cdnjs; test phục vụ bản tải sẵn. Không tải được thì bỏ qua test zip.
  try {
    execFileSync("curl", ["-sSfL", "-o", join(workDir, "jszip.min.js"), JSZIP_URL], { stdio: "pipe", timeout: 30000 });
    jszipPath = join(workDir, "jszip.min.js");
  } catch (_) {
    jszipPath = null;
  }
  // Giống khung mà Artifact bọc quanh trang khi publish.
  const wrapped = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>${body}</body></html>`;
  writeFileSync(join(workDir, "page.html"), wrapped);
  pageUrl = pathToFileURL(join(workDir, "page.html")).href;
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

function fakeClaude(config) {
  window.__config = config;
  window.__calls = [];
  window.__downloads = [];
  if (config.noClaude) return;
  // db giả lưu trong window.name: ghi đồng bộ và còn nguyên khi tải lại trong cùng tab.
  // (localStorage/sessionStorage được Chromium ghi xuống bất đồng bộ, nên tải lại ngay sau khi
  // ghi có thể đọc ra dữ liệu cũ.) Mỗi kịch bản có context riêng nên dữ liệu không lẫn nhau.
  const readAll = () => {
    try {
      return JSON.parse(window.name || "{}");
    } catch (_) {
      return {};
    }
  };
  const writeAll = (all) => { window.name = JSON.stringify(all); };
  window.__flag = (key, value) => {
    const all = readAll();
    if (value === undefined) return all[key];
    all[key] = value;
    writeAll(all);
    return value;
  };
  const read = () => new Map(readAll().db || []);
  const write = (map) => { const all = readAll(); all.db = [...map]; writeAll(all); };
  const storage = {
    get: (k) => read().get(k),
    has: (k) => read().has(k),
    set: (k, v) => { const m = read(); m.set(k, v); write(m); },
    delete: (k) => { const m = read(); m.delete(k); write(m); },
    keys: () => read().keys(),
  };
  const never = () => new Promise(() => {});
  const db = config.hangDb
    ? { doc: () => ({ collection: () => ({ orderBy: () => ({ limit: () => ({ get: never }) }), doc: () => ({ get: never }) }) }) }
    : window.__createFakeDb({ storage, failOn: config.dbFailStages ? (op, path) => op === "set" && path.includes("/stages/") : null });
  const user = { id: async () => "u_test_owner", isOwner: async () => true };
  const sample = async (prompt, options) => {
    const cfg = window.__config;
    if (prompt.startsWith("Bạn chuyển các gợi ý tinh chỉnh")) {
      window.__calls.push({ id: "style_patch", model: options.model, effort: options.effort, tier: options.modelTier, cache: options.cache });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const text = "```json\n" + JSON.stringify(cfg.patchProposal || { summary: "Không có gì.", changes: [] }) + "\n```";
      return { text, truncated: false, modelTierApplied: options.modelTier, modelApplied: options.model };
    }
    if (prompt.startsWith("VAI TRÒ\nBạn là chuyên gia phân tích phong cách viết tiếng Việt")) {
      window.__calls.push({ id: "vl_analysis", model: options.model, effort: options.effort, tier: options.modelTier });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const text = cfg.vlInvalid ? "Xin lỗi, đây không phải JSON." : JSON.stringify(cfg.vlPayload);
      return { text, truncated: false, modelTierApplied: options.modelTier, modelApplied: options.model };
    }
    // Learning prompt chứa YAML của workflow (có "- id: ..."), nên nhận diện nó trước.
    const id = prompt.startsWith("Bạn đang chạy learning loop")
      ? "editorial_learning"
      : prompt.startsWith("Chuyển editorial learning report")
        ? "workflow_tuning"
        : /\n- id: (\S+)/.exec(prompt)[1];
    window.__calls.push({ id, model: options.model, effort: options.effort, tier: options.modelTier, cache: options.cache, marker: cfg.marker ? prompt.includes(cfg.marker) : null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (cfg.failOn === id) throw { code: "rate_limited", message: "Đã chạm giới hạn." };
    if (cfg.holdOn === id && !window.__flag("held")) {
      window.__flag("held", true);
      options.onText({ text: "## Artifact\n\nĐang viết dở…", delta: "" });
      await new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject({ code: "cancelled", message: "Đã dừng.", text: "## Artifact\n\nĐang viết dở…" }));
      });
    }
    if (id === "editorial_learning" || id === "workflow_tuning") {
      const text = id === "editorial_learning" ? "# Báo cáo học\n\n- Người viết thêm chi tiết lá bàng." : "## breath_editor\n- Giữ chi tiết đời thường.";
      options.onText({ text, delta: text });
      return { text, truncated: false, modelTierApplied: options.modelTier, modelApplied: options.model };
    }
    const editor = id === "breath_editor" || id === "editor_agent";
    const artifact = editor
      ? `## Edited Blog\n\n# Chiều mưa\n\nMưa rơi trên mái tôn, ly cà phê tan đá 🌧️. Mình ngồi yên, không vội. ${options.effort === "high" ? "Nhịp chậm." : "Nhịp vừa."}\n\n## Edit Log\n\n- Cắt một câu lặp.`
      : id === "sensory_capture"
        ? 'Tiếng mưa <img src=x onerror="window.__xss=1"> và mùi cà phê.'
        : `Kết quả của ${id}.`;
    const text = `## Artifact\n\n${artifact}\n\n## Handoff\n\nHandoff của ${id}.`;
    options.onText({ text, delta: text });
    return {
      text,
      truncated: cfg.truncateOn === id,
      modelTierApplied: options.modelTier,
      modelApplied: cfg.downgradeOn === id ? undefined : options.model,
    };
  };
  const downloads = {
    save: async (request) => {
      let base64 = null;
      if (request.data instanceof Blob) {
        const bytes = new Uint8Array(await request.data.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
        base64 = btoa(binary);
      }
      window.__downloads.push({ filename: request.filename, data: typeof request.data === "string" ? request.data : null, base64 });
    },
  };
  const noSample = config.noSample || Boolean(window.__flag("noSample"));
  const capabilities = { sample: noSample ? null : sample, downloads: config.noDownloads ? null : downloads, db: config.noDb ? null : db, user };
  window.claude = { use: async (name) => capabilities[name] ?? null };
}

async function openPage(config = {}, { width = 1280, colorScheme = "light" } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, deviceScaleFactor: 1 });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("file:")) return route.continue();
    if (url === JSZIP_URL && jszipPath) return route.fulfill({ path: jszipPath, contentType: "application/javascript" });
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript({ content: `window.__createFakeDb = ${createFakeDb.toString()};` });
  await page.addInitScript(fakeClaude, config);
  await page.goto(pageUrl);
  await ready(page);
  return { context, page, errors };
}

async function ready(page) {
  await page.waitForFunction(() => !document.getElementById("chip-storage").textContent.includes("đang kiểm tra"));
  await page.waitForFunction(() => !document.getElementById("history-note").textContent.startsWith("Đang tải"));
}

async function noHorizontalScroll(page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  assert.ok(scroll <= client, `cuộn ngang: ${scroll} > ${client}`);
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

async function fillAndRun(page, { title = "Chiều mưa", notes = "- Mưa rào bất chợt\n- Mùi cà phê phin 🌧️" } = {}) {
  await page.fill("#title", title);
  await page.fill("#raw-notes", notes);
  await page.click("#run");
}

const status = (page) => page.textContent("#run-status");

for (const [width, colorScheme] of [[390, "light"], [390, "dark"], [1280, "light"], [1280, "dark"]]) {
  test(`trang trống hiển thị đúng ở ${width}px, theme ${colorScheme}`, { skip }, async () => {
    const { context, page, errors } = await openPage({}, { width, colorScheme });
    assert.equal(await page.textContent("#chip-claude"), "Claude: sẵn sàng");
    assert.equal(await page.textContent("#chip-storage"), "Lưu trữ: sẵn sàng");
    assert.ok((await page.textContent("#chip-build")).startsWith(`Phiên bản: ${buildInfo.build_id}`));
    if (buildInfo.commit_date) assert.match(await page.textContent("#chip-build"), / · \d{2}\/\d{2}\/\d{4}$/);
    assert.equal(await page.textContent("#history-note"), "Chưa có lần chạy nào được lưu.");
    assert.ok(await page.isHidden("#run-actions"));
    assert.equal(await page.locator("#stages > li").count(), 6);
    assert.equal(await page.locator('#stages > li[data-status="pending"]').count(), 6);
    assert.equal(await page.inputValue("#desired-length"), "300-600 từ");
    assert.ok(await page.isEnabled("#run"));
    assert.ok(await page.isHidden("#final"), "chưa có bài thì không hiện khung Bản nháp");
    assert.ok(await page.isHidden("#next"));
    await noHorizontalScroll(page);
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(background, colorScheme === "dark" ? "rgb(19, 24, 21)" : "rgb(243, 245, 242)");
    await shot(page, `idle-${width}-${colorScheme}`);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test("chạy liền đủ 6 bước moment/va-natural, đúng model, rồi tải bài", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 1280, colorScheme: "dark" });
  await page.selectOption("#style", "va-natural");
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong cả 6 bước"));
  const calls = await page.evaluate(() => window.__calls);
  assert.deepEqual(calls.map((call) => call.id), bundle.workflows.moment.stage_ids);
  for (const call of calls) {
    const expected = bundle.models.stages[call.id];
    assert.deepEqual([call.model, call.effort, call.tier, call.cache], [expected.model, expected.effort, expected.model_tier, false]);
  }
  assert.equal(await page.locator('#stages > li[data-status="completed"]').count(), 6);
  assert.ok(!(await page.isHidden("#final")));
  assert.match(await page.textContent("#final-text"), /Mưa rơi trên mái tôn/);
  assert.match(await page.textContent("#final-meta"), /moment_edited\.md/);
  assert.ok(!(await page.isHidden("#reflection")));
  await page.click("#download-draft");
  await page.waitForFunction(() => window.__downloads.length === 1);
  const download = (await page.evaluate(() => window.__downloads))[0];
  assert.equal(download.filename, "chiều-mưa.md");
  assert.match(download.data, /^# Chiều mưa/);
  await page.click("#download-run");
  await page.waitForFunction(() => window.__downloads.length === 2);
  assert.match((await page.evaluate(() => window.__downloads))[1].data, /# 6\. gentle_witness Handoff/);
  await noHorizontalScroll(page);
  await shot(page, "done-1280-dark");
  assert.deepEqual(errors, []);
  await context.close();
});

test("nội dung từ model hiển thị dạng chữ, không chạy được mã", { skip }, async () => {
  const { context, page } = await openPage();
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong"));
  await page.click('[data-stage="sensory_capture"] summary');
  assert.match(await page.textContent('[data-stage="sensory_capture"] pre'), /<img src=x/);
  assert.equal(await page.locator("#stages img").count(), 0);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  await context.close();
});

test("lỗi ở một bước: dừng, báo lỗi theo mã, chạy lại bước đó rồi đi tiếp", { skip }, async () => {
  const { context, page, errors } = await openPage({ failOn: "inner_weather" }, { width: 390, colorScheme: "dark" });
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Dừng ở bước inner_weather"));
  const card = page.locator('[data-stage="inner_weather"]');
  assert.equal(await card.getAttribute("data-status"), "failed");
  assert.match(await card.textContent(), /giới hạn sử dụng Claude/);
  assert.equal(await page.locator('#stages > li[data-status="pending"]').count(), 4);
  assert.ok(await page.isHidden("#final"), "chưa có bản biên tập thì không hiện khung Bản nháp");
  await noHorizontalScroll(page);
  await shot(page, "error-390-dark");
  await page.evaluate(() => { window.__config.failOn = null; });
  await card.getByRole("button", { name: "Chạy lại bước này" }).click();
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong cả 6 bước"));
  assert.deepEqual(errors, []);
  await context.close();
});

test("bấm Dừng khi đang viết: giữ phần đã viết, trạng thái đã dừng", { skip }, async () => {
  const { context, page } = await openPage({ holdOn: "moment_writer" });
  await fillAndRun(page);
  // Chờ chữ đang viết (phần tử cùng id hiện "Đang suy nghĩ…" trước khi có chữ).
  await page.waitForFunction(() => /Đang viết dở/.test(document.getElementById("live-moment_writer")?.textContent || ""));
  assert.ok(await page.isDisabled("#raw-notes"));
  await page.click("#stop");
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Đã dừng ở bước moment_writer"));
  const card = page.locator('[data-stage="moment_writer"]');
  assert.match(await card.textContent(), /Đã dừng theo yêu cầu/);
  assert.match(await card.textContent(), /Phần đã viết được/);
  assert.ok(await page.isEnabled("#raw-notes"));
  await context.close();
});

test("chạy từng bước: dừng sau mỗi bước, bấm tiếp để chạy bước sau", { skip }, async () => {
  const { context, page } = await openPage();
  await page.check("#pace-step");
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Đã xong 1/6"));
  assert.ok(!(await page.isHidden("#next")));
  assert.match(await page.textContent("#next"), /Thời tiết bên trong/);
  await page.click("#next");
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Đã xong 2/6"));
  assert.equal((await page.evaluate(() => window.__calls)).length, 2);
  await context.close();
});

test("bị hạ hạng và bị cắt: hiện cảnh báo trên bước", { skip }, async () => {
  const { context, page } = await openPage({ downgradeOn: "sensory_capture", truncateOn: "gentle_witness" });
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong"));
  assert.match(await page.textContent('[data-stage="sensory_capture"] .meta'), /bị hạ xuống hạng default/);
  assert.match(await page.textContent('[data-stage="inner_weather"] .meta'), /đúng model/);
  assert.match(await page.textContent('[data-stage="gentle_witness"]'), /giới hạn độ dài/);
  await context.close();
});

test("đổi sang Deep: 7 bước, độ dài mặc định 1200-1800 từ, kết quả cũ không bị xóa", { skip }, async () => {
  const { context, page } = await openPage();
  await fillAndRun(page);
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong"));
  await page.click("#mode-deep");
  assert.equal(await page.inputValue("#desired-length"), "1200-1800 từ");
  assert.equal(await page.locator("#stages > li").count(), 6, "vẫn hiển thị lần chạy moment");
  await page.click("#run");
  assert.equal(await page.textContent("#run"), "Bấm lần nữa để chạy mới");
  await page.click("#run");
  await page.waitForFunction(() => document.getElementById("run-status").textContent.includes("Xong cả 7 bước"));
  assert.match(await page.textContent("#final-meta"), /edited_blog\.md/);
  await context.close();
});

test("bản nháp form được giữ khi tải lại trang", { skip }, async () => {
  const { context, page } = await openPage();
  await page.click("#mode-deep");
  await page.fill("#raw-notes", "Ghi chú dang dở 🌿");
  await page.waitForTimeout(600);
  await page.reload();
  await ready(page);
  assert.equal(await page.inputValue("#raw-notes"), "Ghi chú dang dở 🌿");
  assert.equal(await page.getAttribute("#mode-deep", "aria-pressed"), "true");
  assert.equal(await page.locator("#stages > li").count(), 7);
  await context.close();
});

test("thiếu input: báo ngay, không gọi Claude", { skip }, async () => {
  const { context, page } = await openPage();
  await page.click("#run");
  assert.match(await page.textContent("#form-note"), /ghi chú thô/);
  assert.equal((await page.evaluate(() => window.__calls)).length, 0);
  await context.close();
});

const doneAll = (page, total) =>
  page.waitForFunction((n) => document.getElementById("run-status").textContent.includes(`Xong cả ${n} bước`), total);

test("lưu lịch sử: tải lại trang vẫn còn, mở lại xem đủ kết quả mà không gọi lại Claude", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 390 });
  await page.selectOption("#style", "va-natural");
  await fillAndRun(page);
  await doneAll(page, 6);
  await page.waitForFunction(() => document.querySelectorAll("#history li").length === 1);
  const item = page.locator("#history button").first();
  assert.match(await item.textContent(), /Chiều mưa/);
  assert.match(await item.textContent(), /Xong 6\/6/);
  assert.equal(await item.getAttribute("aria-current"), "true");
  await page.reload();
  await ready(page);
  assert.equal(await page.locator("#history li").count(), 1);
  await page.locator("#history button").first().click();
  await doneAll(page, 6);
  assert.equal(await page.locator('#stages > li[data-status="completed"]').count(), 6);
  assert.match(await page.textContent("#final-text"), /Mưa rơi trên mái tôn/);
  assert.equal((await page.evaluate(() => window.__calls)).length, 0);
  await noHorizontalScroll(page);
  await shot(page, "history-390-light");
  assert.deepEqual(errors, []);
  await context.close();
});

test("lần chạy bị gián đoạn: mở lại từ lịch sử và chạy tiếp các bước còn lại", { skip }, async () => {
  const { context, page } = await openPage({ holdOn: "moment_writer" });
  await fillAndRun(page);
  // Chờ chữ đang viết hiện ra: lúc đó Claude giả đã ghi cờ "đã treo" nên lần mở lại không treo nữa.
  await page.waitForFunction(() => /Đang viết dở/.test(document.getElementById("live-moment_writer")?.textContent || ""));
  await page.reload();
  await ready(page);
  const item = page.locator("#history button").first();
  assert.match(await item.textContent(), /Đang dở 3\/6/);
  await item.click();
  await page.waitForFunction(() => !document.getElementById("next").hidden);
  assert.equal(await page.textContent("#next"), "Chạy tiếp tới hết");
  await page.click("#next");
  await doneAll(page, 6);
  assert.deepEqual((await page.evaluate(() => window.__calls)).map((c) => c.id), ["moment_writer", "breath_editor", "gentle_witness"]);
  await page.waitForFunction(() => /Xong 6\/6/.test(document.querySelector("#history button").textContent));
  await context.close();
});

test("tải zip: đúng bố cục thư mục run của engine", { skip: skip || (jszipPath ? false : "Không tải được JSZip để test") }, async () => {
  const { context, page } = await openPage();
  await page.selectOption("#style", "va-natural");
  await fillAndRun(page);
  await doneAll(page, 6);
  assert.ok(!(await page.isHidden("#run-actions")));
  await page.click("#download-zip");
  await page.waitForFunction(() => window.__downloads.length === 1);
  const download = (await page.evaluate(() => window.__downloads))[0];
  assert.match(download.filename, /^\d{8}_\d{6}_\d{6}_[0-9a-f]{8}_moment_va-natural_chiều-mưa\.zip$/);
  const zipPath = join(workDir, "run.zip");
  writeFileSync(zipPath, Buffer.from(download.base64, "base64"));
  const names = JSON.parse(execFileSync(process.env.PYTHON || "python3", ["-c", "import json,sys,zipfile;print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))", zipPath], { encoding: "utf8" }));
  const folder = download.filename.replace(/\.zip$/, "");
  for (const file of ["input.md", "metadata.json", "step_outputs.json", "run_log.md", "handoff_log.md", "moment_edited.md", "edit_log.md", "witness_report.md"]) {
    assert.ok(names.includes(`${folder}/${file}`), file);
  }
  await context.close();
});

test("lỗi lưu trữ: báo rõ, lần chạy vẫn hoàn tất", { skip }, async () => {
  const { context, page } = await openPage({ dbFailStages: true });
  await fillAndRun(page);
  await doneAll(page, 6);
  assert.ok(!(await page.isHidden("#persist-note")));
  assert.match(await page.textContent("#persist-note"), /Không lưu được bước .*tải zip/);
  await context.close();
});

test("không có quyền lưu trữ: vẫn chạy được, báo không có lịch sử", { skip }, async () => {
  const { context, page, errors } = await openPage({ noDb: true });
  assert.equal(await page.textContent("#chip-storage"), "Lưu trữ: không khả dụng");
  assert.match(await page.textContent("#history-note"), /không có quyền lưu trữ/);
  await fillAndRun(page);
  await doneAll(page, 6);
  assert.equal(await page.locator("#history li").count(), 0);
  assert.ok(!(await page.isDisabled("#download-run")));
  assert.deepEqual(errors, []);
  await context.close();
});

test("lịch sử không phản hồi: sau 10 giây báo chưa tải được, trang vẫn dùng được", { skip, timeout: 30000 }, async () => {
  // openPage chờ ghi chú lịch sử rời trạng thái "Đang tải", tức là chờ hết 10 giây.
  const { context, page } = await openPage({ hangDb: true });
  assert.match(await page.textContent("#history-note"), /chưa phản hồi sau 10 giây/);
  assert.ok(await page.isEnabled("#run"));
  await context.close();
});

const EDITED = "# Chiều mưa\n\nMưa rơi trên mái tôn, chiếc lá bàng rơi nghiêng chạm vũng nước 🌧️. Mình ngồi yên.";

async function finishRun(page) {
  await page.selectOption("#style", "va-natural");
  await fillAndRun(page);
  await doneAll(page, 6);
}

test("bản cuối: khởi tạo từ bản nháp AI; chưa có hoặc chưa sửa thì không học được", { skip }, async () => {
  const { context, page } = await openPage();
  await finishRun(page);
  assert.equal(await page.inputValue("#production"), await page.textContent("#final-text"));
  assert.ok(await page.isDisabled("#learn-claude"), "chưa sửa gì thì không gọi Claude");
  assert.ok(await page.isEnabled("#learn-offline"));
  assert.match(await page.textContent("#learning-note"), /giống hệt bản nháp AI/);
  await page.fill("#production", "   ");
  assert.ok(await page.isDisabled("#learn-claude"));
  assert.ok(await page.isDisabled("#learn-offline"));
  assert.match(await page.textContent("#learning-note"), /Chưa có bản cuối/);
  await page.click("#production-reset");
  assert.equal(await page.inputValue("#production"), await page.textContent("#final-text"));
  await context.close();
});

test("lưu bản cuối, học qua Claude đúng model; tải lại trang vẫn còn bản cuối và kết quả học", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 390 });
  await finishRun(page);
  await page.fill("#production", EDITED);
  assert.match(await page.textContent("#production-meta"), /chưa lưu/);
  await page.click("#production-save");
  await page.waitForFunction(() => /đã lưu/.test(document.getElementById("production-meta").textContent));
  await page.click("#learn-claude");
  await page.waitForFunction(() => /Đã xong vòng học/.test(document.getElementById("learning-note").textContent));
  const calls = (await page.evaluate(() => window.__calls)).filter((c) => c.id === "editorial_learning" || c.id === "workflow_tuning");
  assert.deepEqual(calls.map((c) => c.id), ["editorial_learning", "workflow_tuning"]);
  for (const call of calls) {
    const expected = bundle.models.learning[call.id];
    assert.deepEqual([call.model, call.effort, call.tier, call.cache], [expected.model, expected.effort, expected.model_tier, false]);
  }
  assert.match(await page.textContent("#learning-report"), /Người viết thêm chi tiết lá bàng/);
  assert.match(await page.textContent("#learning-meta"), /moment · va-natural · so với moment_edited\.md/);
  await noHorizontalScroll(page);
  await shot(page, "learning-390-light");
  await page.reload();
  await ready(page);
  await page.locator("#history button").first().click();
  await page.waitForFunction(() => !document.getElementById("learning-block").hidden);
  assert.equal(await page.inputValue("#production"), EDITED);
  assert.match(await page.textContent("#production-meta"), /đã lưu/);
  assert.match(await page.textContent("#learning-report"), /Người viết thêm chi tiết lá bàng/);
  assert.deepEqual(errors, []);
  await context.close();
});

test("so sánh offline: không gọi Claude, tải kết quả học có nhãn mode và style", { skip }, async () => {
  const { context, page } = await openPage();
  await finishRun(page);
  const before = (await page.evaluate(() => window.__calls)).length;
  await page.fill("#production", EDITED);
  await page.click("#learn-offline");
  await page.waitForFunction(() => /Đã so sánh offline/.test(document.getElementById("learning-note").textContent));
  assert.equal((await page.evaluate(() => window.__calls)).length, before);
  assert.match(await page.textContent("#learning-report"), /^# Báo Cáo Chẩn Đoán Offline \(MOMENT MODE\)/);
  assert.match(await page.textContent("#learning-report"), /\+\+\+ production_blog\.md/);
  assert.match(await page.textContent("#learning-meta"), /không gọi Claude/);
  await page.click("#download-learning");
  await page.waitForFunction(() => window.__downloads.length === 1);
  const download = (await page.evaluate(() => window.__downloads))[0];
  assert.match(download.filename, /^moment_blog_patterns_va-natural_\d{8}_\d{6}_\d{6}\.md$/);
  assert.match(download.data, /^<!-- mode: moment \| style: va-natural \| run: \S+ \| learning: \S+ \| offline -->/);
  await context.close();
});

test("zip có production_blog.md và thư mục learning của engine", { skip: skip || (jszipPath ? false : "Không tải được JSZip để test") }, async () => {
  const { context, page } = await openPage();
  await finishRun(page);
  await page.fill("#production", EDITED);
  await page.click("#learn-offline");
  await page.waitForFunction(() => /Đã so sánh offline/.test(document.getElementById("learning-note").textContent));
  await page.click("#download-zip");
  await page.waitForFunction(() => window.__downloads.length === 1);
  const download = (await page.evaluate(() => window.__downloads))[0];
  const zipPath = join(workDir, "learned.zip");
  writeFileSync(zipPath, Buffer.from(download.base64, "base64"));
  const names = JSON.parse(execFileSync(process.env.PYTHON || "python3", ["-c", "import json,sys,zipfile;print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))", zipPath], { encoding: "utf8" }));
  const folder = download.filename.replace(/\.zip$/, "");
  assert.ok(names.includes(`${folder}/production_blog.md`));
  assert.ok(names.some((name) => /\/learning\/moment\/\d{8}_\d{6}_\d{6}\/moment_blog_patterns\.md$/.test(name)));
  await context.close();
});

test("học qua Claude bị lỗi: báo lỗi theo mã, không lưu kết quả rỗng", { skip }, async () => {
  const { context, page } = await openPage({ failOn: "editorial_learning" });
  await finishRun(page);
  await page.fill("#production", EDITED);
  await page.click("#learn-claude");
  await page.waitForFunction(() => /Vòng học lỗi/.test(document.getElementById("learning-note").textContent));
  assert.match(await page.textContent("#learning-note"), /giới hạn sử dụng Claude/);
  assert.ok(await page.isHidden("#learning-block"));
  await context.close();
});

test("mở lại run khi không có Claude: nút học qua Claude bị khóa, so sánh offline vẫn chạy", { skip }, async () => {
  const { context, page } = await openPage();
  await finishRun(page);
  // Lần mở sau không có capability sample (dữ liệu db giả trong window.name vẫn còn).
  await page.evaluate(() => window.__flag("noSample", true));
  await page.reload();
  await ready(page);
  assert.equal(await page.textContent("#chip-claude"), "Claude: không khả dụng");
  await page.locator("#history button").first().click();
  await page.waitForFunction(() => !document.getElementById("final").hidden);
  await page.fill("#production", EDITED);
  assert.ok(await page.isDisabled("#learn-claude"));
  assert.match(await page.textContent("#learning-note"), /Học qua Claude cần mở trang trong claude\.ai/);
  await page.click("#learn-offline");
  await page.waitForFunction(() => /Đã so sánh offline/.test(document.getElementById("learning-note").textContent));
  await context.close();
});

for (const [name, config, message] of [
  ["sample trả null", { noSample: true }, /Không gọi được Claude/],
  ["không có window.claude", { noClaude: true }, /cần được mở trong claude\.ai/],
]) {
  test(`không có Claude (${name}): trang vẫn hiển thị, nút chạy bị khóa`, { skip }, async () => {
    const { context, page, errors } = await openPage(config, { width: 390 });
    assert.match(await page.textContent("#banner"), message);
    assert.ok(await page.isDisabled("#run"));
    assert.equal(await page.locator("#stages > li").count(), 6);
    await noHorizontalScroll(page);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

// --- ART-6.1: cấu hình model riêng và A/B mù ---------------------------------

const dbDoc = (page, path) => page.evaluate((key) => new Map(JSON.parse(window.name || "{}").db || []).get(key) ?? null, path);

test("cấu hình model: chọn preset, lưu vào vùng riêng, lần chạy dùng đúng model; tải lại vẫn còn; về mặc định", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 390 });
  await page.click("#settings summary");
  assert.equal(await page.textContent("#settings-summary"), "Cân bằng (mặc định)");
  assert.ok(await page.isDisabled("#settings-save"));
  await page.selectOption("#preset", "fast");
  assert.match(await page.textContent("#settings-note"), /chưa lưu/);
  assert.equal(await page.textContent("#settings-summary"), "Cân bằng (mặc định)", "chưa lưu thì chưa áp dụng");
  await page.click("#settings-save");
  await page.waitForFunction(() => /Đã lưu vào tài khoản/.test(document.getElementById("settings-note").textContent));
  assert.equal(await page.textContent("#settings-summary"), "Nhanh");
  const saved = await dbDoc(page, "data/users/u_test_owner/settings");
  assert.equal(saved.preset, "fast");
  assert.equal(saved.overrides.stages.breath_editor, undefined, "chỉ lưu phần khác mặc định");
  assert.deepEqual(saved.overrides.stages.sensory_capture, { model: "claude-sonnet-5-5", effort: "medium" });
  assert.match(await page.textContent('[data-stage="sensory_capture"] .meta'), /Sonnet 5\.5 · medium/);

  await fillAndRun(page);
  await doneAll(page, 6);
  const calls = await page.evaluate(() => window.__calls);
  const fast = { sensory_capture: ["claude-sonnet-5-5", "medium"], inner_weather: ["claude-sonnet-5-5", "medium"], cosmic_signal_reader: ["claude-sonnet-5-5", "medium"], moment_writer: ["claude-opus-5-5", "medium"], breath_editor: ["claude-opus-5-5", "medium"], gentle_witness: ["claude-sonnet-5-5", "medium"] };
  for (const call of calls) assert.deepEqual([call.model, call.effort], fast[call.id], call.id);
  await page.waitForFunction(() => /Nhanh/.test(document.querySelector("#history button")?.textContent || ""));

  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.getElementById("settings-summary").textContent === "Nhanh");
  await page.click("#settings summary");
  assert.equal(await page.inputValue("#preset"), "fast");
  // Chỉnh riêng một bước: preset thành Tùy chỉnh, hiện model mặc định để đối chiếu.
  await page.selectOption("#effort-stages-gentle_witness", "low");
  assert.equal(await page.inputValue("#preset"), "custom");
  assert.equal(await page.textContent("#s-default-stages-gentle_witness"), "", "trùng mặc định thì không đánh dấu");
  await page.selectOption("#model-stages-gentle_witness", "claude-opus-5-5");
  assert.equal(await page.textContent("#s-default-stages-gentle_witness"), "mặc định: Sonnet 5.5 · low");
  await page.click("#settings-save");
  await page.waitForFunction(() => document.getElementById("settings-summary").textContent === "Tùy chỉnh");
  assert.deepEqual((await dbDoc(page, "data/users/u_test_owner/settings")).overrides.stages.gentle_witness, { model: "claude-opus-5-5", effort: "low" });

  await page.click("#settings-reset");
  await page.waitForFunction(() => document.getElementById("settings-summary").textContent === "Cân bằng (mặc định)");
  assert.deepEqual((await dbDoc(page, "data/users/u_test_owner/settings")).overrides, {});
  assert.equal(await page.inputValue("#preset"), "balanced");
  assert.ok(await page.isDisabled("#settings-reset"));
  await noHorizontalScroll(page);
  await shot(page, "settings-390-light");
  assert.deepEqual(errors, []);
  await context.close();
});

test("cấu hình model khi không có quyền lưu trữ: lưu trong trình duyệt", { skip }, async () => {
  const { context, page } = await openPage({ noDb: true });
  await page.click("#settings summary");
  await page.selectOption("#preset", "max");
  await page.click("#settings-save");
  await page.waitForFunction(() => /trong trình duyệt này/.test(document.getElementById("settings-note").textContent));
  const local = await page.evaluate(() => JSON.parse(localStorage.getItem("mindful-blog-workflow:model-settings:v1")));
  assert.equal(local.preset, "max");
  await fillAndRun(page);
  await doneAll(page, 6);
  for (const call of await page.evaluate(() => window.__calls)) assert.deepEqual([call.model, call.effort], ["claude-opus-5-5", "high"]);
  await context.close();
});

test("A/B mù: chạy hai cấu hình, giấu cấu hình tới khi chốt, lưu phiên và hiện trong lịch sử sau khi chốt", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 1280 });
  await page.fill("#title", "Chiều mưa");
  await page.fill("#raw-notes", "- Mưa rào bất chợt");
  await page.click("#ab-setup summary");
  assert.match(await page.textContent("#ab-cost"), /12 lần/);
  await page.selectOption("#ab-config-2", "preset:balanced");
  await page.click("#ab-start");
  assert.match(await page.textContent("#ab-note"), /giống hệt/);
  assert.equal((await page.evaluate(() => window.__calls)).length, 0);

  await page.selectOption("#ab-config-2", "preset:max");
  await page.click("#ab-start");
  await page.waitForFunction(() => !document.getElementById("ab-choose").hidden);
  const calls = await page.evaluate(() => window.__calls);
  assert.equal(calls.length, 12);
  const byRun = [calls.slice(0, 6), calls.slice(6)];
  const isMax = (list) => list.every((call) => call.model === "claude-opus-5-5" && call.effort === "high");
  const isBalanced = (list) => list.every((call) => call.model === bundle.models.stages[call.id].model && call.effort === bundle.models.stages[call.id].effort);
  assert.ok((isMax(byRun[0]) && isBalanced(byRun[1])) || (isMax(byRun[1]) && isBalanced(byRun[0])));

  // Trước khi chốt: khung A/B không có tên cấu hình hay tên model.
  const blindText = await page.textContent("#ab-view");
  for (const secret of ["Cân bằng", "Chất lượng tối đa", "Opus", "Sonnet", "claude-", "high"]) assert.ok(!blindText.includes(secret), secret);
  assert.equal(await page.locator("#ab-drafts article").count(), 2);
  assert.ok(await page.isHidden("#ab-reveal"));
  assert.equal(await page.textContent("#history-note"), "Chưa có lần chạy nào được lưu.", "bài A/B chưa chốt bị ẩn khỏi lịch sử");
  const maxLetter = (await page.textContent('#ab-drafts article[data-letter="A"]')).includes("Nhịp chậm") ? "A" : "B";

  await page.click("#ab-decide");
  assert.match(await page.textContent("#ab-choose-note"), /Hãy chọn/);
  await page.check(`#ab-choice-${maxLetter.toLowerCase()}`);
  await page.fill("#ab-reason", "Nhịp chậm hợp giọng mình");
  await page.click("#ab-decide");
  await page.waitForFunction(() => !document.getElementById("ab-reveal").hidden);
  const chosenRow = await page.textContent(`#ab-reveal li[data-letter="${maxLetter}"]`);
  assert.match(chosenRow, /Chất lượng tối đa/);
  assert.match(chosenRow, /bạn chọn/);
  assert.match(await page.textContent("#ab-reveal"), /Cân bằng/);
  assert.match(await page.textContent("#ab-reveal"), /Ghi chú: Nhịp chậm hợp giọng mình/);

  await page.waitForFunction(() => document.querySelectorAll("#history li").length === 2);
  assert.match(await page.textContent("#history"), new RegExp(`A/B · bài ${maxLetter} ✓`));
  const sessionId = await page.getAttribute("#ab-list button", "data-ab");
  const session = await dbDoc(page, `data/users/u_test_owner/blog/ab/${sessionId}`);
  assert.equal(session.status, "decided");
  assert.equal(session.choice, maxLetter);
  assert.equal(session.configs[session.chosen_config].preset, "max");
  assert.equal(session.note, "Nhịp chậm hợp giọng mình");
  assert.equal(session.run_ids.length, 2);
  for (const runId of session.run_ids) {
    const runDoc = await dbDoc(page, `data/users/u_test_owner/blog/runs/${runId}`);
    assert.equal(runDoc.ab_session.decided, true);
    assert.equal(runDoc.status, "completed");
  }
  await noHorizontalScroll(page);
  await shot(page, "ab-decided-1280");

  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.querySelectorAll("#ab-list li").length === 1);
  assert.match(await page.textContent("#ab-list"), /Chọn: Chất lượng tối đa/);
  await page.click("#ab-setup summary");
  await page.click("#ab-list button");
  await page.waitForFunction(() => !document.getElementById("ab-reveal").hidden);
  assert.equal(await page.locator("#ab-drafts article").count(), 2);
  assert.equal((await page.evaluate(() => window.__calls)).length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("A/B bị gián đoạn: mở lại phiên và chạy tiếp; bấm Dừng rồi chạy tiếp", { skip }, async () => {
  const { context, page, errors } = await openPage({ holdOn: "moment_writer" }, { width: 390 });
  await page.fill("#raw-notes", "- Mưa rào bất chợt");
  await page.click("#ab-setup summary");
  await page.selectOption("#ab-config-2", "preset:fast");
  await page.click("#ab-start");
  await page.waitForFunction(() => /bài A · bước 4\/6/.test(document.getElementById("ab-status").textContent));
  await page.waitForFunction(() => window.__flag("held") === true);
  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.querySelectorAll("#ab-list li").length === 1);
  assert.match(await page.textContent("#ab-list"), /Chưa chọn/);
  await page.click("#ab-setup summary");
  await page.click("#ab-list button");
  await page.waitForFunction(() => !document.getElementById("ab-resume").hidden);
  await page.click("#ab-resume");
  await page.waitForFunction(() => !document.getElementById("ab-choose").hidden);
  assert.equal((await page.evaluate(() => window.__calls)).length, 3 + 6, "chỉ chạy các bước còn thiếu");

  // Dừng giữa chừng ở phiên mới rồi chạy tiếp: bước bị dừng được chạy lại.
  await page.evaluate(() => {
    window.__flag("held", false);
    window.__calls = [];
  });
  await page.click("#ab-close");
  await page.fill("#raw-notes", "- Mưa rào bất chợt");
  await page.click("#ab-start");
  await page.waitForFunction(() => window.__flag("held") === true);
  await page.click("#ab-stop");
  await page.waitForFunction(() => /đã dừng/.test(document.getElementById("ab-status").textContent));
  assert.ok(await page.isVisible("#ab-resume"));
  await page.click("#ab-resume");
  await page.waitForFunction(() => !document.getElementById("ab-choose").hidden);
  const ids = (await page.evaluate(() => window.__calls)).map((call) => call.id);
  assert.equal(ids.filter((id) => id === "moment_writer").length, 3, "bài đầu: lần bị dừng + lần chạy lại; bài sau: một lần");
  await noHorizontalScroll(page);
  assert.deepEqual(errors, []);
  await context.close();
});

// --- ART-7: tải final_blog.md và run_log.md -------------------------------------

test("tải final_blog.md (bản cuối đang có, kể cả chưa lưu) và run_log.md đúng định dạng engine", { skip }, async () => {
  const { context, page, errors } = await openPage({}, { width: 390 });
  await finishRun(page);
  assert.ok(await page.isEnabled("#download-final"), "bản cuối khởi tạo từ bản nháp AI nên tải được ngay");
  await page.fill("#production", "");
  assert.ok(await page.isDisabled("#download-final"), "bản cuối trống thì không tải");
  await page.fill("#production", EDITED);
  await page.click("#download-final");
  await page.waitForFunction(() => window.__downloads.length === 1);
  const final = (await page.evaluate(() => window.__downloads))[0];
  assert.equal(final.filename, "final_blog.md");
  assert.equal(final.data, EDITED.endsWith("\n") ? EDITED : EDITED + "\n");
  assert.match(await page.textContent("#learning-note"), /Đã lưu final_blog\.md/);

  await page.click("#download-runlog");
  await page.waitForFunction(() => window.__downloads.length === 2);
  const log = (await page.evaluate(() => window.__downloads))[1];
  assert.equal(log.filename, "run_log.md");
  const titles = [...log.data.matchAll(/^# (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(titles.slice(0, 2), ["Run Metadata", "Author Input"]);
  for (const [i, id] of bundle.workflows.moment.stage_ids.entries()) assert.ok(titles.includes(`${i + 1}. ${id} Artifact`), id);
  assert.ok(!titles.some((t) => /Handoff/.test(t)), "run_log.md không chứa handoff (handoff ở handoff_log.md)");
  assert.ok(log.data.endsWith("\n") && !log.data.endsWith("\n\n"));
  assert.equal(JSON.parse(log.data.split("# Run Metadata\n\n")[1].split("\n\n# Author Input")[0]).mode, "moment");
  await noHorizontalScroll(page);
  assert.deepEqual(errors, []);
  await context.close();
});

test("run_log.md tải riêng giống hệt run_log.md trong zip", { skip: skip || (jszipPath ? false : "Không tải được JSZip để test") }, async () => {
  const { context, page } = await openPage();
  await finishRun(page);
  await page.click("#download-runlog");
  await page.click("#download-zip");
  await page.waitForFunction(() => window.__downloads.length === 2);
  const [log, zip] = await page.evaluate(() => window.__downloads);
  const zipPath = join(workDir, "runlog.zip");
  writeFileSync(zipPath, Buffer.from(zip.base64, "base64"));
  const folder = zip.filename.replace(/\.zip$/, "");
  const inZip = execFileSync(process.env.PYTHON || "python3", ["-c", "import sys,zipfile;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode('utf-8'))", zipPath, `${folder}/run_log.md`], { encoding: "utf8" });
  assert.equal(log.data, inZip);
  await context.close();
});

test("không có quyền tải file: hai nút tải bị khóa", { skip }, async () => {
  const { context, page } = await openPage({ noDownloads: true });
  await finishRun(page);
  assert.ok(await page.isDisabled("#download-final"));
  assert.ok(await page.isDisabled("#download-runlog"));
  await context.close();
});

// --- ART-5.1: bản vá style có duyệt ------------------------------------------

function patchProposal() {
  const data = bundle.styles.moment["va-natural"].files["breath_editor.yaml"].data;
  return {
    summary: "Giữ chi tiết đời thường.",
    changes: [
      { file: "breath_editor.yaml", path: ["purpose"], op: "replace", before: data.purpose, value: "Làm nhẹ bài nhưng giữ chi tiết đời thường như lá bàng.\n", reason: "Người viết thêm chi tiết đời thường.", source: "Giữ chi tiết đời thường." },
      { file: "breath_editor.yaml", path: ["do_not"], op: "add", value: "Không cắt chi tiết đời thường cụ thể.", reason: "Người viết thêm lại chi tiết.", source: "Giữ chi tiết đời thường." },
      { file: "breath_editor.yaml", path: ["name"], op: "replace", before: data.name, value: "khac", reason: "Thử khóa bảo vệ.", source: "x" },
    ],
  };
}

const MARKER = "Không cắt chi tiết đời thường cụ thể.";

test("bản vá style: đề xuất, duyệt, lưu, tải zip mà Python áp được, dùng thử khi chạy mới", { skip }, async () => {
  const { context, page, errors } = await openPage({ patchProposal: patchProposal(), marker: MARKER });
  await finishRun(page);
  await page.fill("#production", EDITED);
  await page.click("#learn-claude");
  await page.waitForFunction(() => /Đã xong vòng học/.test(document.getElementById("learning-note").textContent));
  assert.ok(await page.isVisible("#patch-block"));
  assert.ok(await page.isHidden("#style-patch-field"), "chưa có bản vá thì không hiện ô dùng thử");
  await page.click("#patch-propose");
  await page.waitForFunction(() => !document.getElementById("patch-review").hidden);
  const call = (await page.evaluate(() => window.__calls)).find((c) => c.id === "style_patch");
  const expected = bundle.models.learning.style_patch;
  assert.deepEqual([call.model, call.effort, call.tier], [expected.model, expected.effort, expected.model_tier]);
  assert.equal(await page.locator("#patch-changes > li").count(), 3);
  assert.ok(await page.isDisabled("#patch-pick-2"), "thay đổi chạm khóa bảo vệ không chọn được");
  assert.match(await page.textContent("#patch-changes > li:nth-child(3)"), /Khóa gốc được bảo vệ/);
  assert.ok(await page.isDisabled("#patch-save"), "chưa chọn gì thì không lưu");
  assert.match(await page.textContent("#patch-note"), /chưa có gì được lưu/);
  await page.check("#patch-pick-0");
  await page.check("#patch-pick-1");
  assert.equal(await page.textContent("#patch-save"), "Lưu bản vá (2 thay đổi đã chọn)");
  await noHorizontalScroll(page);
  await shot(page, "patch-review-1280-light");
  await page.click("#patch-save");
  await page.waitForFunction(() => document.querySelectorAll("#patches-list > li").length === 1);
  assert.match(await page.textContent("#patches-list"), /moment · va-natural · 2 thay đổi/);
  assert.match(await page.textContent("#patches-list"), /Dùng thử được/);

  if (jszipPath) {
    await page.click("[data-patch-zip]");
    await page.waitForFunction(() => window.__downloads.some((d) => d.filename.startsWith("style_patch_")));
    const download = (await page.evaluate(() => window.__downloads)).find((d) => d.filename.startsWith("style_patch_"));
    const zipPath = join(workDir, "style_patch.zip");
    writeFileSync(zipPath, Buffer.from(download.base64, "base64"));
    // Kênh repo của Python kiểm tra bản vá trên skill thật (dry-run: không ghi file).
    const script = "import json,sys;sys.path.insert(0,sys.argv[2]);from engine.style_patch import apply_patch_to_repo;print(json.dumps(apply_patch_to_repo(open(sys.argv[1],'rb').read(),dry_run=True)))";
    const result = JSON.parse(execFileSync(process.env.PYTHON || "python3", ["-c", script, zipPath, join(ARTIFACT_DIR, "..")], { encoding: "utf8" }));
    assert.deepEqual([result.files, result.changes, result.dry_run], [["breath_editor.yaml"], 2, true]);
  }

  await page.click("[data-patch-try]");
  assert.ok(await page.isVisible("#style-patch-field"));
  assert.notEqual(await page.inputValue("#style-patch"), "");
  await page.click("#run");
  await page.click("#run");
  await doneAll(page, 6);
  const editorCalls = (await page.evaluate(() => window.__calls)).filter((c) => c.id === "breath_editor");
  assert.deepEqual(editorCalls.map((c) => c.marker), [false, true], "lần chạy thử dùng skill đã vá");
  assert.match(await page.textContent("#final-meta"), /bản vá dùng thử: 2 thay đổi/);
  assert.ok(await page.isDisabled("#patch-propose") || (await page.isHidden("#patch-block")));

  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.querySelectorAll("#patches-list > li").length === 1);
  await page.locator("#history button").first().click();
  await page.waitForFunction(() => !document.getElementById("final").hidden);
  assert.match(await page.textContent("#final-meta"), /bản vá dùng thử: 2 thay đổi/);
  assert.deepEqual(errors, []);
  await context.close();
});

test("bản vá style: bản đã vào repo tự ẩn, bản lỗi thời không dùng thử hay tải được", { skip }, async () => {
  const { context, page, errors } = await openPage();
  const file = bundle.styles.moment["va-natural"].files["breath_editor.yaml"];
  const base = { schema_version: 1, mode: "moment", style: "va-natural", summary: "s", source: { origin: "artifact", run_id: null, learning_id: null }, changes: [{ file: "breath_editor.yaml", path: ["do_not"], op: "add", before: null, value: "x", reason: "r", source: "s" }] };
  const merged = { ...base, id: "p_merged", created_at: "2026-12-01T00:00:00.000Z", files: { "breath_editor.yaml": { base_hash: "a".repeat(64), patched_hash: file.base_hash } } };
  const outdated = { ...base, id: "p_outdated", created_at: "2026-12-02T00:00:00.000Z", files: { "breath_editor.yaml": { base_hash: "b".repeat(64), patched_hash: "c".repeat(64) } } };
  await page.evaluate(async (items) => {
    const db = await window.claude.use("db");
    for (const item of items) await db.doc(`data/users/u_test_owner/blog/patches/${item.id}`).set(item);
  }, [merged, outdated]);
  await page.reload();
  await ready(page);
  await page.waitForFunction(() => document.querySelectorAll("#patches-list > li").length === 1);
  assert.match(await page.textContent("#patches-note"), /1 bản vá đã vào repo được ẩn/);
  assert.match(await page.textContent("#patches-list"), /Lỗi thời/);
  assert.ok(await page.isDisabled("[data-patch-try]"));
  assert.ok(await page.isDisabled("[data-patch-zip]"));
  await page.selectOption("#style", "va-natural");
  assert.ok(await page.isHidden("#style-patch-field"), "bản lỗi thời không có trong ô dùng thử");
  assert.deepEqual(errors, []);
  await context.close();
});

// --- ART-8.2: Voice Lab bước 1–2 ------------------------------------------------

const VL_SAMPLES = [
  "Sáng nay mưa phùn. Mình pha một ấm trà, ngồi nhìn hiên nhà ướt.\nKhông vội gì cả.",
  "Chiều đi bộ qua chợ, mùi rau thơm và tiếng rao lẫn vào nhau. Mình chậm lại một nhịp.",
  "Tối ngồi viết vài dòng. Mình hỏi: hôm nay mình có thật sự ở đây không?",
];

function vlPayload() {
  return {
    dna: {
      tone: { description: "Điềm tĩnh, tự sự nhẹ nhàng.", strength: 0.7, do: ["Giữ nhịp chậm"], avoid: ["Giọng hô hào"] },
      sensory_density: { description: "Nhiều chi tiết giác quan đời thường.", strength: 0.8, do: ["Tả mùi, âm thanh"], avoid: [] },
    },
    evidence: [
      { sample_id: "sample_1", dimension: "tone", claim: "Câu ngắn, bình thản.", exact_quote: "Không vội gì cả.", stance: "support" },
      { sample_id: "sample_3", dimension: "tone", claim: "Tự hỏi nội tâm.", exact_quote: "hôm nay mình có thật sự ở đây không?", stance: "support" },
      { sample_id: "sample_2", dimension: "sensory_density", claim: "Kết hợp mùi và âm thanh.", exact_quote: "mùi rau thơm và tiếng rao lẫn vào nhau", stance: "support" },
      { sample_id: "sample_2", dimension: "tone", claim: "Quote bịa.", exact_quote: "Câu này không có trong mẫu.", stance: "support" },
    ],
    warnings: [],
  };
}

async function openVoiceLab(config) {
  const opened = await openPage(config);
  await opened.page.click("#view-voicelab");
  await opened.page.waitForFunction(() => !document.getElementById("voicelab-view").hidden);
  return opened;
}

async function fillVlSamples(page) {
  await page.fill("#vl-name", "Giọng chậm");
  for (let i = 0; i < VL_SAMPLES.length; i += 1) {
    if (i) await page.click("#vl-add");
    await page.locator(".vl-sample-text").nth(i).fill(VL_SAMPLES[i]);
  }
}

test("Voice Lab: dán mẫu, phân tích, loại evidence, lưu vào data/users/<id>/voicelab", { skip }, async () => {
  const { context, page, errors } = await openVoiceLab({ vlPayload: vlPayload() });
  assert.ok(await page.isHidden("#write-view"));
  assert.ok(await page.isDisabled("#vl-analyze"), "chưa có mẫu thì không phân tích");
  assert.match(await page.textContent("#vl-summary-warn"), /ít nhất một mẫu/);
  await fillVlSamples(page);
  assert.match(await page.textContent("#vl-summary"), /3 mẫu dùng được .* 1 lần gọi Claude \(một lượt\)/);
  await page.click("#vl-analyze");
  await page.waitForFunction(() => !document.getElementById("vl-review").hidden);
  const calls = (await page.evaluate(() => window.__calls)).filter((c) => c.id === "vl_analysis");
  const expected = bundle.models.voice_lab.vl_analysis;
  assert.deepEqual(calls.map((c) => [c.model, c.effort]), [[expected.model, expected.effort]]);
  assert.match(await page.textContent("#vl-overview"), /Bản nháp/);
  assert.match(await page.textContent("#vl-overview"), /3 evidence giữ lại/);
  assert.match(await page.textContent("#vl-warnings"), /Đã loại 1 evidence không hợp lệ/);
  const tone = page.locator('[data-vl-dim="tone"]');
  assert.equal(await tone.locator(".vl-claim").count(), 2);
  assert.match(await tone.locator(".vl-model-rejected summary").textContent(), /1 evidence bị hệ thống loại/);
  assert.equal(await page.locator('[data-vl-dim="humor"]').count(), 0, "chiều rỗng không thành thẻ");
  assert.match(await page.textContent("#vl-missing"), /Chưa đủ evidence \(10 chiều\): .*Sự hài hước/);
  const before = await tone.locator(".vl-dim-head .h-meta").textContent();
  await noHorizontalScroll(page);
  await shot(page, "voicelab-review-1280-light");

  await tone.locator("[data-vl-toggle]").first().click();
  assert.match(await page.textContent("#vl-overview"), /2 evidence giữ lại · 1 bạn đã loại/);
  assert.equal(await tone.locator("[data-vl-toggle]").first().textContent(), "Khôi phục");
  assert.notEqual(await tone.locator(".vl-dim-head .h-meta").textContent(), before, "chiều có evidence bị loại được tính lại confidence");

  // Dữ liệu nằm dưới data/users/<id>/voicelab; hồ sơ là bản nháp, giữ lựa chọn loại evidence.
  await page.waitForFunction(async () => {
    const db = await window.claude.use("db");
    const snap = await db.doc("data/users/u_test_owner/voicelab").collection("drafts").get();
    return snap.docs.length === 1 && snap.docs[0].data().rejected_ids.length === 1;
  });
  const stored = await page.evaluate(async () => {
    const db = await window.claude.use("db");
    const drafts = await db.doc("data/users/u_test_owner/voicelab").collection("drafts").get();
    const draft = drafts.docs[0].data();
    const samples = await db.doc(`data/users/u_test_owner/voicelab/drafts/${draft.id}`).collection("samples").get();
    return { draft, samples: samples.docs.map((d) => d.data()) };
  });
  assert.equal(stored.draft.name, "Giọng chậm");
  assert.equal(stored.draft.analysis.profile.status, "draft");
  assert.equal(stored.draft.analysis.profile.is_draft, true);
  assert.equal(stored.samples.length, 3);
  assert.equal(stored.samples[2].text, VL_SAMPLES[2]);

  await page.reload();
  await ready(page);
  await page.click("#view-voicelab");
  await page.waitForFunction(() => document.querySelectorAll("#vl-drafts > li").length === 1);
  assert.match(await page.textContent("#vl-drafts"), /Giọng chậm/);
  await page.click("[data-vl-draft]");
  await page.waitForFunction(() => !document.getElementById("vl-review").hidden);
  assert.match(await page.textContent("#vl-overview"), /1 bạn đã loại/);
  assert.equal(await page.inputValue(".vl-sample-text >> nth=1"), VL_SAMPLES[1]);
  assert.ok(await page.isHidden("#vl-stale"));
  await page.locator(".vl-sample-text").nth(1).fill(VL_SAMPLES[1] + " Thêm.");
  await page.waitForFunction(() => !document.getElementById("vl-stale").hidden);
  assert.deepEqual(errors, []);
  await context.close();
});

test("Voice Lab: đọc file .md/.txt; JSON lỗi không tạo DNA, hồ sơ vẫn nháp", { skip }, async () => {
  const { context, page, errors } = await openVoiceLab({ vlInvalid: true });
  await page.setInputFiles("#vl-files", [
    { name: "bai-1.md", mimeType: "text/markdown", buffer: Buffer.from("\uFEFF" + VL_SAMPLES[0]) },
    { name: "bai-2.txt", mimeType: "text/plain", buffer: Buffer.from(VL_SAMPLES[1]) },
    { name: "anh.png", mimeType: "image/png", buffer: Buffer.from("x") },
  ]);
  assert.equal(await page.locator(".vl-sample").count(), 2);
  assert.equal(await page.inputValue(".vl-sample-name >> nth=0"), "bai-1");
  assert.equal(await page.inputValue(".vl-sample-text >> nth=0"), VL_SAMPLES[0], "bỏ BOM");
  assert.match(await page.textContent("#vl-note"), /anh\.png \(chỉ nhận \.md\/\.txt\)/);
  assert.match(await page.textContent("#vl-summary-warn"), /Nên có ít nhất 3 mẫu/);
  await page.click("#vl-analyze");
  await page.waitForFunction(() => !document.getElementById("vl-error").hidden);
  assert.match(await page.textContent("#vl-error"), /invalid_model_output.*Chưa có hồ sơ giọng văn nào được tạo/);
  assert.ok(await page.isHidden("#vl-review"));
  const draft = await page.evaluate(async () => {
    const db = await window.claude.use("db");
    const snap = await db.doc("data/users/u_test_owner/voicelab").collection("drafts").get();
    return snap.docs[0].data();
  });
  assert.equal(draft.analysis, null);
  assert.equal(draft.status, "draft");
  assert.deepEqual([draft.last_error.code, draft.last_error.api_called], ["invalid_model_output", true]);
  await page.setViewportSize({ width: 390, height: 900 });
  await noHorizontalScroll(page);
  await shot(page, "voicelab-error-390-light");
  assert.deepEqual(errors, []);
  await context.close();
});
