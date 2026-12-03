// Giao diện bản vá style có duyệt (ART-5.1): đề xuất từ gợi ý tinh chỉnh, duyệt từng thay
// đổi, lưu, tải zip để đưa vào repo, và chọn bản vá để chạy thử. Logic nằm ở ../core/style_patch.js.
import {
  buildPatch,
  describePath,
  patchStatus,
  patchZipFiles,
  proposeStylePatch,
  runPatchRecord,
} from "../core/style_patch.js";
import { $, h } from "./dom.js";

const STATUS_LABEL = { active: ["Dùng thử được", "ok"], outdated: ["Lỗi thời", "warn"], merged: ["Đã vào repo", "ok"] };

/**
 * @param app  {state, renderAll, saveFile, dbErrorText, formatWhen, selectedLearning, setStyle}
 */
export function createPatchPanel(app) {
  const { state } = app;
  const local = { patches: [], proposal: null, picked: new Set(), message: "", listMessage: "", lastSavedId: null };

  const statusOf = (patch) => patchStatus(state.bundle, patch);
  const visible = () => local.patches.filter((patch) => statusOf(patch) !== "merged");
  const activeFor = (mode, style) => local.patches.filter((patch) => patch.mode === mode && patch.style === style && statusOf(patch) === "active");

  async function load() {
    if (!state.repo) {
      local.listMessage = "Không có lưu trữ: bản vá chỉ giữ trong lần mở này; hãy tải zip để giữ lại.";
      render();
      return;
    }
    try {
      local.patches = await state.repo.listStylePatches();
      local.listMessage = "";
    } catch (error) {
      local.listMessage = `Chưa tải được bản vá: ${app.dbErrorText(error)}`;
    }
    render();
  }

  /** Bản vá được chọn cho lần chạy mới (đã kiểm còn dùng được), hoặc null. */
  function patchForNewRun() {
    const id = $("style-patch").value;
    const patch = id ? local.patches.find((item) => item.id === id) : null;
    return patch && statusOf(patch) === "active" && patch.mode === state.mode && patch.style === $("style").value ? runPatchRecord(patch) : null;
  }

  function renderPicker() {
    const style = $("style").value;
    const options = activeFor(state.mode, style);
    const select = $("style-patch");
    const current = select.value;
    select.replaceChildren(
      h("option", { value: "", text: "Không dùng (style gốc)" }),
      ...options.map((patch) => h("option", { value: patch.id, text: `${app.formatWhen(patch.created_at)} · ${patch.changes.length} thay đổi` })),
    );
    select.value = options.some((patch) => patch.id === current) ? current : "";
    $("style-patch-field").hidden = !options.length;
    $("style-patch-hint").textContent = select.value
      ? "Lần chạy sẽ dùng style gốc cộng các thay đổi của bản vá (chưa vào repo)."
      : "Có bản vá chưa vào repo cho style này; chọn để chạy thử.";
  }

  function renderProposal() {
    const session = app.selectedLearning();
    const run = state.run;
    const canPropose = Boolean(session && session.kind !== "offline" && session.status === "completed" && (session.tuning_suggestions || "").trim());
    const blocker = !session
      ? ""
      : session.kind === "offline"
        ? "So sánh offline chỉ là checklist cố định, không chuyển thành bản vá. Hãy học qua Claude."
        : !canPropose
          ? "Vòng học này chưa có gợi ý tinh chỉnh."
          : run?.stylePatch
            ? "Lần chạy này dùng bản vá dùng thử. Hãy đưa bản vá đó vào repo rồi học từ lần chạy mới."
            : !state.client
              ? "Đề xuất bản vá cần mở trang trong claude.ai."
              : "";
    $("patch-block").hidden = !session;
    $("patch-propose").disabled = state.busy || Boolean(blocker) || !canPropose;
    $("patch-note").textContent = local.message || blocker;
    const proposal = local.proposal;
    $("patch-review").hidden = !proposal;
    if (!proposal) return;
    $("patch-summary").textContent = `${proposal.mode} · ${proposal.style} · ${proposal.summary}`;
    const items = proposal.changes.map((change, index) => {
      const review = proposal.review[index];
      const ok = review.status === "ok";
      const id = `patch-pick-${index}`;
      const before = change.op === "add" ? "(chưa có; thêm mới)" : change.before ?? "";
      const after = change.op === "remove" ? "(xóa)" : change.value ?? "";
      return h(
        "li",
        { class: ok ? "patch-change" : "patch-change rejected" },
        h(
          "label",
          { class: "patch-head", for: id },
          h("input", { type: "checkbox", id, disabled: !ok || state.busy, checked: local.picked.has(index), onchange: (event) => togglePick(index, event.target.checked) }),
          h("span", { class: "patch-path", text: `${change.op} · ${describePath(change)}` }),
        ),
        h("div", { class: "patch-diff" }, h("span", { class: "label", text: "Trước" }), h("pre", { class: "text", text: before }), h("span", { class: "label", text: "Sau" }), h("pre", { class: "text", text: after })),
        h("p", { class: "hint", text: change.reason }),
        h("p", { class: "hint", text: `Căn cứ: ${change.source}` }),
        ok ? null : h("p", { class: "hint warn-text", text: `Không áp được: ${review.message}` }),
      );
    });
    $("patch-changes").replaceChildren(...items);
    if (!items.length) $("patch-changes").replaceChildren(h("li", { class: "hint", text: "Claude không đề xuất thay đổi nào." }));
    $("patch-save").disabled = state.busy || !local.picked.size;
    $("patch-save").textContent = `Lưu bản vá (${local.picked.size} thay đổi đã chọn)`;
  }

  function togglePick(index, checked) {
    if (checked) local.picked.add(index);
    else local.picked.delete(index);
    renderProposal();
  }

  function renderList() {
    const items = visible();
    const hiddenCount = local.patches.length - items.length;
    $("patches-count").textContent = items.length ? `(${items.length})` : "";
    $("patches-note").textContent = [local.listMessage, hiddenCount ? `${hiddenCount} bản vá đã vào repo được ẩn.` : ""].filter(Boolean).join(" ");
    $("patches-list").replaceChildren(
      ...items.map((patch) => {
        const status = statusOf(patch);
        const [label, tone] = STATUS_LABEL[status];
        return h(
          "li",
          { class: patch.id === local.lastSavedId ? "patch-item current" : "patch-item" },
          h("span", { class: "h-title", text: `${patch.mode} · ${patch.style} · ${patch.changes.length} thay đổi` }),
          h("span", { class: "h-meta" }, h("span", { text: app.formatWhen(patch.created_at) }), h("span", { class: tone, text: label }), h("span", { text: patch.summary })),
          h(
            "span",
            { class: "row" },
            h("button", { type: "button", class: "small", "data-patch-zip": patch.id, disabled: state.busy || status !== "active" || !state.downloads || !window.JSZip, onclick: () => downloadZip(patch), text: "Tải bản vá (.zip)" }),
            h("button", { type: "button", class: "small", "data-patch-try": patch.id, disabled: state.busy || status !== "active", onclick: () => tryPatch(patch), text: "Dùng thử" }),
          ),
          status === "outdated" ? h("span", { class: "hint", text: "Skill trong bản build này đã đổi; hãy học lại để tạo bản vá mới." }) : null,
        );
      }),
    );
  }

  function render() {
    renderPicker();
    renderProposal();
    renderList();
  }

  async function propose() {
    const session = app.selectedLearning();
    const run = state.run;
    if (state.busy || !session || !run) return;
    state.busy = true;
    state.controller = new AbortController();
    local.message = "Đang nhờ Claude chuyển gợi ý thành bản vá…";
    local.proposal = null;
    local.picked.clear();
    app.renderAll();
    try {
      const result = await proposeStylePatch({
        bundle: { ...state.bundle, models: app.activeModels() },
        mode: run.mode,
        style: run.style,
        suggestions: session.tuning_suggestions,
        client: state.client,
        signal: state.controller.signal,
      });
      local.proposal = { ...result, mode: run.mode, style: run.style, runId: run.id, learningId: session.id };
      const okCount = result.review.filter((item) => item.status === "ok").length;
      local.message = `Có ${result.changes.length} đề xuất, ${okCount} áp được. Tích chọn những thay đổi bạn đồng ý; chưa có gì được lưu.`;
    } catch (error) {
      local.message = error.message || String(error);
    } finally {
      state.busy = false;
      state.controller = null;
      app.renderAll();
    }
  }

  async function save() {
    const proposal = local.proposal;
    if (!proposal || !local.picked.size || state.busy) return;
    const changes = [...local.picked].sort((a, b) => a - b).map((index) => proposal.changes[index]);
    let patch;
    try {
      patch = await buildPatch({ bundle: state.bundle, mode: proposal.mode, style: proposal.style, summary: proposal.summary, changes, source: { run_id: proposal.runId, learning_id: proposal.learningId } });
    } catch (error) {
      local.message = error.message || String(error);
      render();
      return;
    }
    let note = "Đã lưu bản vá.";
    if (state.repo) {
      try {
        await state.repo.saveStylePatch(patch);
      } catch (error) {
        note = `Không lưu được bản vá: ${app.dbErrorText(error)} Bản vá vẫn dùng được trong lần mở này; hãy tải zip để giữ lại.`;
      }
    } else {
      note = "Bản vá chỉ giữ trong lần mở này; hãy tải zip để giữ lại.";
    }
    local.patches.unshift(patch);
    local.lastSavedId = patch.id;
    local.proposal = null;
    local.picked.clear();
    local.message = `${note} Tải zip rồi chạy artifact/apply_style_patch.py để đưa vào repo, hoặc bấm "Dùng thử" để chạy với bản vá.`;
    $("patches").open = true;
    render();
  }

  function discard() {
    if (state.busy) return;
    local.proposal = null;
    local.picked.clear();
    local.message = "Đã bỏ đề xuất.";
    render();
  }

  async function downloadZip(patch) {
    if (!window.JSZip || !state.downloads) return;
    try {
      const zip = new window.JSZip();
      for (const [path, text] of Object.entries(patchZipFiles(state.bundle, patch))) zip.file(path, text);
      const blob = await zip.generateAsync({ type: "blob" });
      await app.saveFile(`style_patch_${patch.id}.zip`, blob, (note) => {
        local.listMessage = note;
        renderList();
      });
    } catch (error) {
      local.listMessage = `Không tạo được zip bản vá: ${(error && error.message) || error}`;
      renderList();
    }
  }

  function tryPatch(patch) {
    if (state.busy) return;
    app.setStyle(patch.mode, patch.style);
    renderPicker();
    $("style-patch").value = patch.id;
    renderPicker();
    $("raw-notes").focus();
  }

  function bind() {
    $("patch-propose").addEventListener("click", propose);
    $("patch-save").addEventListener("click", save);
    $("patch-discard").addEventListener("click", discard);
    $("style").addEventListener("change", renderPicker);
  }

  /** Lỗi chặn mở lại run có bản vá dùng thử (đã vào repo hoặc lỗi thời), hoặc null. */
  function runProblem(run) {
    if (!run.stylePatch) return null;
    const status = statusOf(run.stylePatch);
    if (status === "active") return null;
    return status === "merged"
      ? "Bản vá dùng thử của lần chạy này đã vào repo; chỉ xem được."
      : "Bản vá dùng thử của lần chạy này không còn khớp với bản build; chỉ xem được.";
  }

  /** Bỏ đề xuất đang duyệt (đổi sang lần chạy khác). */
  function reset() {
    local.proposal = null;
    local.picked.clear();
    local.message = "";
  }

  return { load, render, renderPicker, patchForNewRun, bind, runProblem, reset };
}
