// Giao diện Voice Lab bước 1–2 (ART-8.2): nhập mẫu văn (dán hoặc đọc file .md/.txt trong
// trình duyệt), phân tích bằng Claude, rồi duyệt từng evidence. Hồ sơ luôn là bản nháp; lỗi
// model không bao giờ sinh DNA giả. Logic nằm ở ../vl/analyzer.js và ../vl/review.js.
import { stableSkillHash } from "../core/pyyaml.js";
import { analyzeSamples } from "../vl/analyzer.js";
import { isoNow } from "../vl/models.js";
import { applyEvidenceDecisions, evidenceByDimension, MAX_SAMPLES, rejectionText, summarizeSamples } from "../vl/review.js";
import { $, h } from "./dom.js";

const DRAFT_SCHEMA = 1;
const MAX_FILE_BYTES = 200 * 1024;
const ROUTING_LABEL = { single_pass: "một lượt", multi_pass: "chia lô rồi tổng hợp" };
const STANCE_LABEL = { support: "ủng hộ", contradict: "ngược lại" };

/** Dấu vân tay của bộ mẫu, để biết mẫu đã đổi sau lần phân tích. */
const samplesDigest = (samples) => stableSkillHash(samples.map((sample) => sample.text || ""));

const blankSample = () => ({ name: "", text: "" });

/**
 * @param app  {state, dbErrorText, formatWhen, activeModels, renderAll}
 */
export function createVoiceLabPanel(app) {
  const { state } = app;
  const local = {
    drafts: [],
    draft: null,
    samples: [blankSample()],
    digest: null,
    dirty: false,
    message: "",
    error: false,
    listMessage: "",
    saving: Promise.resolve(),
  };

  function newDraft() {
    const now = isoNow();
    return { schema: DRAFT_SCHEMA, id: null, name: "", mode: "deep", created_at: now, updated_at: now, sample_count: 0, status: "draft", analysis: null, rejected_ids: [], last_error: null };
  }

  async function load() {
    if (!local.draft) local.draft = newDraft();
    if (!state.repo) {
      local.listMessage = "Không có lưu trữ: hồ sơ chỉ giữ trong lần mở này.";
      render();
      return;
    }
    try {
      local.drafts = await state.repo.listVoiceDrafts();
      local.listMessage = local.drafts.length ? "" : "Chưa có hồ sơ nào.";
    } catch (error) {
      local.listMessage = `Chưa tải được hồ sơ: ${app.dbErrorText(error)}`;
    }
    render();
  }

  // --- Lưu ------------------------------------------------------------------

  /** Ghi hồ sơ (và mẫu nếu withSamples) nối tiếp nhau; trả thông báo lỗi hoặc "". */
  function persist({ withSamples = false } = {}) {
    const run = async () => {
      const draft = local.draft;
      draft.name = draft.name.trim() || "Hồ sơ chưa đặt tên";
      draft.updated_at = isoNow();
      if (withSamples) draft.sample_count = local.samples.length;
      if (!state.repo) {
        if (!draft.id) draft.id = `local_${Date.now()}`;
        upsertListed(draft);
        return "";
      }
      try {
        if (!draft.id) await state.repo.createVoiceDraft(draft);
        else await state.repo.saveVoiceDraft(draft);
        if (withSamples) await state.repo.saveVoiceSamples(draft.id, local.samples);
        if (withSamples) local.dirty = false;
        upsertListed(draft);
        return "";
      } catch (error) {
        return `Không lưu được hồ sơ: ${app.dbErrorText(error)}`;
      }
    };
    local.saving = local.saving.then(run, run);
    return local.saving;
  }

  function upsertListed(draft) {
    const copy = structuredClone(draft);
    local.drafts = [copy, ...local.drafts.filter((item) => item.id !== draft.id)];
    local.listMessage = "";
  }

  // --- Hiển thị -------------------------------------------------------------

  function currentProfile() {
    const analysis = local.draft?.analysis;
    if (!analysis) return null;
    return applyEvidenceDecisions(state.bundle, analysis.profile, local.draft.rejected_ids, { sampleCount: analysis.sample_count });
  }

  function renderSamples() {
    const busy = state.busy;
    $("vl-name").value = local.draft.name;
    $("vl-mode").value = local.draft.mode;
    $("vl-name").disabled = busy;
    $("vl-mode").disabled = busy;
    const list = $("vl-samples");
    // Không dựng lại ô đang gõ: chỉ dựng khi số mẫu đổi hoặc nạp hồ sơ khác.
    if (list.dataset.key !== `${local.draft.id}:${local.samples.length}:${local.renderKey || 0}`) {
      list.dataset.key = `${local.draft.id}:${local.samples.length}:${local.renderKey || 0}`;
      list.replaceChildren(
        ...local.samples.map((sample, index) =>
          h(
            "li",
            { class: "vl-sample" },
            h(
              "div",
              { class: "row vl-sample-head" },
              h("span", { class: "label", text: `Mẫu ${index + 1}` }),
              h("input", { type: "text", class: "vl-sample-name", "aria-label": `Tên mẫu ${index + 1}`, placeholder: "Tên (không bắt buộc)", value: sample.name, oninput: (event) => editSample(index, "name", event.target.value) }),
              h("button", { type: "button", class: "small ghost", "data-vl-remove": index, onclick: () => removeSample(index), text: "Bỏ" }),
            ),
            h("textarea", { class: "vl-sample-text", rows: "6", "aria-label": `Nội dung mẫu ${index + 1}`, placeholder: "Dán một bài bạn đã viết…", oninput: (event) => editSample(index, "text", event.target.value) }),
          ),
        ),
      );
      list.querySelectorAll("textarea").forEach((area, index) => (area.value = local.samples[index].text));
    }
    for (const control of list.querySelectorAll("input, textarea, button")) control.disabled = busy;
    $("vl-add").disabled = busy || local.samples.length >= MAX_SAMPLES;
    $("vl-files").disabled = busy || local.samples.length >= MAX_SAMPLES;

    const summary = summarizeSamples(state.bundle, local.samples);
    const parts = [`${summary.usable} mẫu dùng được`, `${summary.words.toLocaleString("vi-VN")} từ`];
    if (summary.calls) parts.push(`${summary.calls} lần gọi Claude (${ROUTING_LABEL[summary.routing]})`);
    $("vl-summary").textContent = parts.join(" · ");
    $("vl-summary-warn").textContent = summary.blocker || summary.warning || "";
    $("vl-summary-warn").className = summary.blocker ? "hint bad-text" : "hint warn-text";
    const blocker = summary.blocker || (!state.client ? "Phân tích cần mở trang trong claude.ai." : "");
    $("vl-analyze").disabled = busy || Boolean(blocker);
    $("vl-analyze").textContent = local.draft.analysis ? "Phân tích lại bằng Claude" : "Phân tích bằng Claude";
    $("vl-save").disabled = busy;
    $("vl-new").disabled = busy;
    $("vl-stop").hidden = !(busy && local.analyzing);
    $("vl-note").textContent = local.message;
    $("vl-note").className = local.error ? "hint bad-text" : "hint";
  }

  function renderDrafts() {
    $("vl-drafts-note").textContent = local.listMessage;
    $("vl-drafts").replaceChildren(
      ...local.drafts.map((draft) =>
        h(
          "li",
          {},
          h(
            "button",
            { type: "button", "aria-current": draft.id === local.draft?.id ? "true" : null, "data-vl-draft": draft.id, disabled: state.busy, onclick: () => openDraft(draft.id) },
            h("span", { class: "h-title", text: draft.name }),
            h(
              "span",
              { class: "h-meta" },
              h("span", { text: app.formatWhen(draft.updated_at) }),
              h("span", { text: `${draft.mode} · ${draft.sample_count} mẫu` }),
              draft.analysis
                ? h("span", { class: "ok", text: `Đã phân tích · confidence ${draft.analysis.profile.confidence}` })
                : draft.last_error
                  ? h("span", { class: "bad", text: "Phân tích lỗi" })
                  : h("span", { class: "warn", text: "Chưa phân tích" }),
            ),
          ),
        ),
      ),
    );
  }

  function renderReview() {
    const draft = local.draft;
    const analysis = draft.analysis;
    $("vl-error").hidden = !draft.last_error;
    if (draft.last_error) {
      $("vl-error").textContent = `Lần phân tích gần nhất lỗi (${draft.last_error.code}): ${draft.last_error.message}${analysis ? " Kết quả bên dưới là của lần phân tích thành công trước đó." : " Chưa có hồ sơ giọng văn nào được tạo."}`;
    }
    $("vl-review").hidden = !analysis;
    $("vl-empty").hidden = Boolean(analysis) || Boolean(draft.last_error);
    if (!analysis) return;
    const profile = currentProfile();
    const stale = local.digest && analysis.samples_digest && local.digest !== analysis.samples_digest;
    $("vl-stale").hidden = !stale;
    const rejectedCount = draft.rejected_ids.length;
    $("vl-overview").replaceChildren(
      h("span", { class: "chip", text: "Bản nháp" }),
      h("span", { text: `Confidence ${profile.confidence}` }),
      h("span", { text: `${analysis.sample_count} mẫu · ${ROUTING_LABEL[analysis.routing_mode] || analysis.routing_mode} · ${analysis.usage.api_calls} lần gọi` }),
      h("span", { text: `${profile.evidence.length} evidence giữ lại${rejectedCount ? ` · ${rejectedCount} bạn đã loại` : ""}` }),
      h("span", { text: `Phân tích lúc ${app.formatWhen(analysis.analyzed_at)}` }),
    );
    $("vl-warnings").replaceChildren(...analysis.warnings.map((text) => h("li", { text })));
    $("vl-warnings").hidden = !analysis.warnings.length;

    const sampleName = (id) => {
      const index = Number(String(id).replace("sample_", "")) - 1;
      const sample = (analysis.samples_meta || [])[index];
      return sample?.name ? `Mẫu ${index + 1} · ${sample.name}` : `Mẫu ${index + 1}`;
    };
    const grouped = evidenceByDimension(state.bundle, analysis.profile, draft.rejected_ids);
    // Chiều không có mô tả và không có evidence nào: gom thành một dòng thay vì một thẻ rỗng.
    const isEmpty = (item) => !item.claims.length && !item.model_rejected.length && !profile.dna[item.dimension].description;
    const empty = grouped.dimensions.filter(isEmpty);
    $("vl-missing").hidden = !empty.length;
    $("vl-missing").textContent = `Chưa đủ evidence (${empty.length} chiều): ${empty.map((item) => item.label).join(", ")}.`;
    $("vl-dimensions").replaceChildren(
      ...grouped.dimensions.filter((item) => !isEmpty(item)).map(({ dimension, label, claims, model_rejected }) => {
        const dna = profile.dna[dimension];
        return h(
          "li",
          { class: "vl-dim", "data-vl-dim": dimension },
          h(
            "div",
            { class: "vl-dim-head" },
            h("h3", { text: label }),
            dna.description ? h("span", { class: "h-meta" }, h("span", { text: `độ mạnh ${dna.strength}` }), h("span", { class: dna.confidence ? "" : "warn", text: `confidence ${dna.confidence}` })) : null,
          ),
          h("p", { class: dna.description ? "" : "hint", text: dna.description || "Chưa đủ evidence cho chiều này." }),
          claims.length
            ? h(
                "ul",
                { class: "vl-claims" },
                ...claims.map((claim) =>
                  h(
                    "li",
                    { class: claim.user_rejected ? "vl-claim rejected" : "vl-claim" },
                    h("blockquote", { text: claim.exact_quote }),
                    h("p", { text: claim.claim }),
                    h(
                      "div",
                      { class: "row vl-claim-foot" },
                      h("span", { class: "hint", text: `${sampleName(claim.sample_id)} · ${STANCE_LABEL[claim.stance] || claim.stance}` }),
                      h("button", {
                        type: "button",
                        class: "small",
                        "data-vl-toggle": claim.id,
                        "aria-pressed": claim.user_rejected ? "true" : "false",
                        disabled: state.busy,
                        onclick: () => toggleEvidence(claim.id),
                        text: claim.user_rejected ? "Khôi phục" : "Loại",
                      }),
                    ),
                  ),
                ),
              )
            : null,
          model_rejected.length
            ? h(
                "details",
                { class: "vl-model-rejected" },
                h("summary", { text: `${model_rejected.length} evidence bị hệ thống loại` }),
                h("ul", {}, ...model_rejected.filter((claim) => claim.rejection_reason !== "user_rejected").map((claim) => h("li", {}, h("span", { class: "hint", text: `${rejectionText(claim.rejection_reason)}: ` }), h("span", { text: claim.exact_quote || claim.claim })))),
              )
            : null,
        );
      }),
    );
    $("vl-telemetry").replaceChildren(
      ...analysis.telemetry.map((record) => {
        const mismatch = record.model_applied && record.model_applied !== record.model;
        return h("li", {}, h("span", { text: record.stage_id }), h("span", { text: record.model_applied || record.model }), mismatch ? h("span", { class: "warn", text: `yêu cầu ${record.model}` }) : null, h("span", { class: record.status === "completed" ? "ok" : "bad", text: record.status }));
      }),
    );
  }

  function render() {
    if (!local.draft) local.draft = newDraft();
    renderSamples();
    renderDrafts();
    renderReview();
  }

  // --- Hành động ------------------------------------------------------------

  function markDirty() {
    local.dirty = true;
    local.message = "";
    local.error = false;
    samplesDigest(local.samples).then((digest) => {
      local.digest = digest;
      renderReview();
    });
  }

  function editSample(index, key, value) {
    local.samples[index][key] = value;
    markDirty();
    renderSamples();
  }

  function addSample(sample = blankSample()) {
    if (local.samples.length >= MAX_SAMPLES) return false;
    const empty = local.samples.findIndex((item) => !item.text.trim() && !item.name.trim());
    if (sample.text && empty >= 0) local.samples[empty] = sample;
    else local.samples.push(sample);
    return true;
  }

  function removeSample(index) {
    if (state.busy) return;
    local.samples.splice(index, 1);
    if (!local.samples.length) local.samples.push(blankSample());
    local.renderKey = (local.renderKey || 0) + 1;
    markDirty();
    renderSamples();
  }

  async function readFiles(event) {
    const files = [...event.target.files];
    event.target.value = "";
    const skipped = [];
    for (const file of files) {
      if (!/\.(md|markdown|txt)$/i.test(file.name)) {
        skipped.push(`${file.name} (chỉ nhận .md/.txt)`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skipped.push(`${file.name} (quá 200 KB)`);
        continue;
      }
      const text = (await file.text()).replace(/^﻿/, "");
      if (!addSample({ name: file.name.replace(/\.(md|markdown|txt)$/i, ""), text })) {
        skipped.push(`${file.name} (đã đủ ${MAX_SAMPLES} mẫu)`);
      }
    }
    local.renderKey = (local.renderKey || 0) + 1;
    markDirty();
    local.message = skipped.length ? `Bỏ qua: ${skipped.join(", ")}.` : `Đã đọc ${files.length} file.`;
    local.error = Boolean(skipped.length);
    renderSamples();
  }

  async function save() {
    if (state.busy) return;
    const problem = await persist({ withSamples: true });
    local.message = problem || (state.repo ? "Đã lưu hồ sơ nháp và các mẫu." : "Đã giữ hồ sơ trong lần mở này (không có lưu trữ).");
    local.error = Boolean(problem);
    render();
  }

  async function analyze() {
    if (state.busy || !state.client) return;
    const summary = summarizeSamples(state.bundle, local.samples);
    if (summary.blocker) return;
    state.busy = true;
    local.analyzing = true;
    state.controller = new AbortController();
    local.message = `Đang phân tích ${summary.usable} mẫu (${summary.calls} lần gọi Claude)…`;
    local.error = false;
    app.renderAll();
    const draft = local.draft;
    const saveProblem = await persist({ withSamples: true });
    try {
      const result = await analyzeSamples({
        bundle: { ...state.bundle, models: app.activeModels() },
        samples: local.samples.map((sample) => sample.text),
        slug: draft.id || "temp",
        mode: draft.mode,
        client: state.client,
        signal: state.controller.signal,
      });
      draft.analysis = {
        profile: result.profile,
        routing_mode: result.routing_mode,
        usage: result.usage,
        warnings: result.warnings,
        telemetry: result.telemetry,
        analyzed_at: isoNow(),
        sample_count: summary.usable,
        samples_digest: await samplesDigest(local.samples),
        samples_meta: local.samples.map((sample) => ({ name: sample.name })),
      };
      draft.rejected_ids = [];
      draft.last_error = null;
      draft.status = "analyzed";
      local.message = "Phân tích xong. Duyệt evidence ở bên phải: loại những câu không đúng giọng bạn.";
    } catch (error) {
      draft.last_error = {
        code: error.code || "error",
        message: error.userMessage || error.message || String(error),
        detail: error.detail || "",
        at: isoNow(),
        api_called: Boolean(error.apiCalled),
      };
      local.message = draft.last_error.message;
      local.error = true;
    } finally {
      const problem = await persist();
      if (problem || saveProblem) {
        local.message = [local.message, problem || saveProblem, "Kết quả vẫn ở trên trang trong lần mở này."].join(" ");
        local.error = true;
      }
      state.busy = false;
      local.analyzing = false;
      state.controller = null;
      app.renderAll();
    }
  }

  async function toggleEvidence(id) {
    if (state.busy) return;
    const ids = new Set(local.draft.rejected_ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    local.draft.rejected_ids = [...ids];
    renderReview();
    renderDrafts();
    const problem = await persist();
    if (problem) {
      local.message = `${problem} Lựa chọn vẫn giữ trong lần mở này.`;
      local.error = true;
      renderSamples();
    }
  }

  async function openDraft(id) {
    if (state.busy || id === local.draft?.id) return;
    if (local.dirty && !window.confirm("Mẫu đang sửa chưa lưu sẽ mất. Mở hồ sơ khác?")) return;
    if (!state.repo) {
      const draft = local.drafts.find((item) => item.id === id);
      if (draft) setCurrent(structuredClone(draft), local.samples);
      return;
    }
    try {
      const loaded = await state.repo.loadVoiceDraft(id);
      if (!loaded) throw new Error("Hồ sơ không còn tồn tại.");
      setCurrent(loaded.draft, loaded.samples.map((sample) => ({ name: sample.name, text: sample.text })));
      local.message = "";
      local.error = false;
    } catch (error) {
      local.message = `Không mở được hồ sơ: ${error.message || app.dbErrorText(error)}`;
      local.error = true;
    }
    render();
  }

  function setCurrent(draft, samples) {
    local.draft = draft;
    local.samples = samples.length ? samples : [blankSample()];
    local.dirty = false;
    local.renderKey = (local.renderKey || 0) + 1;
    local.digest = null;
    samplesDigest(local.samples).then((digest) => {
      local.digest = digest;
      renderReview();
    });
  }

  function startNew() {
    if (state.busy) return;
    if (local.dirty && !window.confirm("Mẫu đang sửa chưa lưu sẽ mất. Tạo hồ sơ mới?")) return;
    setCurrent(newDraft(), []);
    local.message = "";
    local.error = false;
    render();
  }

  function bind() {
    $("vl-name").addEventListener("input", (event) => {
      local.draft.name = event.target.value;
      local.dirty = true;
    });
    $("vl-mode").addEventListener("change", (event) => {
      local.draft.mode = event.target.value;
      local.dirty = true;
    });
    $("vl-add").addEventListener("click", () => {
      if (addSample()) {
        markDirty();
        renderSamples();
      }
    });
    $("vl-files").addEventListener("change", readFiles);
    $("vl-save").addEventListener("click", save);
    $("vl-analyze").addEventListener("click", analyze);
    $("vl-stop").addEventListener("click", () => state.controller && state.controller.abort());
    $("vl-new").addEventListener("click", startNew);
    $("vl-reload").addEventListener("click", load);
  }

  return { load, render, bind };
}
