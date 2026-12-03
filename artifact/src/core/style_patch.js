// Bản vá style có duyệt (ART-5.1): port của engine/style_patch.py (golden test).
// Model đề xuất các thay đổi nhỏ trên giá trị chuỗi; code kiểm tra từng thay đổi trên
// skill gốc của bundle, người viết tích chọn, rồi áp tất định. Style hệ thống vẫn chỉ đọc:
// bản vá được dùng thử trong Artifact và đưa vào repo bằng zip + artifact/apply_style_patch.py.
import { PyFloat, cloneData, safeDump, stableSkillHash, tagFloats } from "./pyyaml.js";
import { pyStrip } from "./pycompat.js";
import { parseWithSchema } from "./schema.js";
import { utcStamp } from "./run_record.js";

export const PATCH_FILE = "style_patch.json";

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isInt = (value) => typeof value === "number" && Number.isInteger(value);
const isMapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof PyFloat);

/** Skill của style theo thứ tự stage của flow: [{file, stageId, data}] (data đã bọc số thực). */
export function styleSkills(bundle, mode, style) {
  const workflow = bundle.workflows[mode];
  const files = bundle.styles[mode][style].files;
  return workflow.stage_ids.map((stageId) => {
    const file = workflow.stage_files[stageId];
    return { file, stageId, data: tagFloats(files[file].data, files[file].float_paths) };
  });
}

export function filesData(bundle, mode, style) {
  return Object.fromEntries(styleSkills(bundle, mode, style).map(({ file, data }) => [file, data]));
}

function renderTemplate(template, values) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!has(values, key)) throw new Error(`Thiếu giá trị cho placeholder ${key}`);
    return values[key];
  });
}

/** Port của build_style_patch_prompt. */
export function buildStylePatchPrompt({ bundle, mode, style, suggestions, skills = null }) {
  const block = bundle.style_patch;
  const entries = skills || styleSkills(bundle, mode, style).map(({ file, data }) => [file, safeDump(data)]);
  const prompt = renderTemplate(block.prompt_template, {
    STYLE: style,
    MODE: mode,
    FILES: entries.map(([file]) => file).join(", "),
    PROTECTED_KEYS: block.protected_root_keys.join(", "),
    MAX_CHANGES: String(block.max_changes),
    SUGGESTIONS: pyStrip(suggestions),
    SKILLS: entries.map(([file, text]) => `### ${file}\n\`\`\`yaml\n${text}\`\`\`\n\n`).join(""),
  });
  return `${prompt}\n\nRESPONSE SCHEMA (JSON Schema)\n${block.schema_text}`;
}

/** Kiểm tra đầu ra model theo schema (fail-closed) và trả {summary, changes} đã điền mặc định. */
export function parseProposal(bundle, value) {
  return parseWithSchema(bundle.style_patch.schema, value);
}

function resolveParent(data, path) {
  let node = data;
  for (const segment of path.slice(0, -1)) {
    if (isMapping(node) && typeof segment === "string" && has(node, segment)) node = node[segment];
    else if (Array.isArray(node) && isInt(segment) && segment >= 0 && segment < node.length) node = node[segment];
    else return [false, null];
  }
  return [true, node];
}

function hasKey(parent, key) {
  if (isMapping(parent)) return typeof key === "string" && has(parent, key);
  if (Array.isArray(parent)) return isInt(key) && key >= 0 && key < parent.length;
  return false;
}

const nonEmpty = (value) => typeof value === "string" && pyStrip(value) !== "";

function checkChange(data, change) {
  const { path, op } = change;
  if (!path.length) return ["empty_path", null];
  if (typeof path[0] === "string" && change.protectedKeys.includes(path[0])) return ["protected_key", null];
  const [found, parent] = resolveParent(data, path);
  if (!found) return ["path_not_found", null];
  const last = path[path.length - 1];
  const where = [change.file, ...path];

  if (op === "replace") {
    if (!hasKey(parent, last)) return ["path_not_found", null];
    const current = parent[last];
    if (typeof current !== "string") return ["not_string", null];
    if (change.before !== current) return ["before_mismatch", null];
    if (!nonEmpty(change.value)) return ["empty_value", null];
    if (change.value === current) return ["no_change", null];
    return [null, where];
  }
  if (op === "add") {
    if (!nonEmpty(change.value)) return ["empty_value", null];
    if (hasKey(parent, last) && Array.isArray(parent[last])) {
      if (parent[last].includes(change.value)) return ["duplicate", null];
      return [null, [...where, "<append>", change.value]];
    }
    // Khóa dạng số nguyên ("0", "12") bị object JS đổi thứ tự, nên không cho thêm.
    if (isMapping(parent) && typeof last === "string" && !has(parent, last) && !/^(?:0|[1-9][0-9]*)$/.test(last)) return [null, where];
    return ["add_target_invalid", null];
  }
  if (!(Array.isArray(parent) && hasKey(parent, last))) return ["remove_target_invalid", null];
  const current = parent[last];
  if (typeof current !== "string") return ["remove_target_invalid", null];
  if (change.before !== current) return ["before_mismatch", null];
  return [null, where];
}

/** Port của review_changes: [{index, status, code, message}] theo thứ tự thay đổi. */
export function reviewChanges(bundle, data, changes) {
  const block = bundle.style_patch;
  const taken = new Set();
  return changes.map((change, index) => {
    let code = null;
    if (index >= block.max_changes) code = "too_many";
    else if (!has(data, change.file)) code = "unknown_file";
    else {
      const [error, where] = checkChange(data[change.file], { ...change, protectedKeys: block.protected_root_keys });
      code = error;
      if (!code) {
        const key = JSON.stringify(where);
        if (taken.has(key)) code = "conflict";
        else taken.add(key);
      }
    }
    if (!code) return { index, status: "ok", code: null, message: "" };
    return { index, status: "rejected", code, message: block.messages[code].replace("{max}", String(block.max_changes)) };
  });
}

/** Port của apply_changes: chỉ nhận thay đổi hợp lệ; trả bản sao các file bị đổi. */
export function applyChanges(bundle, data, changes) {
  const bad = reviewChanges(bundle, data, changes).find((result) => result.status !== "ok");
  if (bad) throw new Error(`Thay đổi #${bad.index + 1} không hợp lệ: ${bad.message}`);
  const patched = {};
  const target = (file) => {
    if (!has(patched, file)) patched[file] = cloneData(data[file]);
    return patched[file];
  };
  for (const change of changes) {
    if (change.op !== "replace") continue;
    const [, parent] = resolveParent(target(change.file), change.path);
    parent[change.path[change.path.length - 1]] = change.value;
  }
  for (const change of changes) {
    if (change.op !== "add") continue;
    const [, parent] = resolveParent(target(change.file), change.path);
    const last = change.path[change.path.length - 1];
    if (hasKey(parent, last) && Array.isArray(parent[last])) parent[last].push(change.value);
    else parent[last] = change.value;
  }
  const removals = changes.filter((change) => change.op === "remove");
  removals.sort((a, b) => b.path[b.path.length - 1] - a.path[a.path.length - 1]);
  for (const change of removals) {
    const [, parent] = resolveParent(target(change.file), change.path);
    parent.splice(change.path[change.path.length - 1], 1);
  }
  return patched;
}

/** Tạo bản vá từ các thay đổi đã chọn: document cùng dạng StylePatchDocument của Python. */
export async function buildPatch({ bundle, mode, style, summary, changes, source, now = new Date() }) {
  const data = filesData(bundle, mode, style);
  const patched = applyChanges(bundle, data, changes);
  const files = {};
  for (const file of Object.keys(patched).sort()) {
    files[file] = { base_hash: await stableSkillHash(data[file]), patched_hash: await stableSkillHash(patched[file]) };
  }
  return {
    schema_version: bundle.style_patch.schema_version,
    id: `${utcStamp(now)}_${mode}_${style}`,
    mode,
    style,
    created_at: now.toISOString(),
    summary,
    source: { origin: "artifact", run_id: source?.run_id ?? null, learning_id: source?.learning_id ?? null },
    files,
    changes: changes.map(({ file, path, op, before, value, reason, source: from }) => ({ file, path, op, before: before ?? null, value: value ?? null, reason, source: from })),
  };
}

/** Các file trong zip bản vá (đường dẫn -> nội dung), cùng bố cục build_patch_zip của Python. */
export function patchZipFiles(bundle, patch) {
  const patched = applyChanges(bundle, filesData(bundle, patch.mode, patch.style), patch.changes);
  const files = { [PATCH_FILE]: JSON.stringify(patch, null, 2) };
  for (const file of Object.keys(patched).sort()) files[`skills/${patch.mode}/${patch.style}/${file}`] = safeDump(patched[file]);
  return files;
}

/**
 * Trạng thái bản vá so với bundle đang chạy:
 * - "merged": mọi file trong bundle đã đúng bản đã vá (đã vào repo) → ẩn.
 * - "outdated": skill trong bundle đã đổi khác bản gốc của bản vá → không dùng thử được.
 * - "active": dùng thử được.
 */
export function patchStatus(bundle, patch) {
  const style = bundle.styles[patch.mode]?.[patch.style];
  if (!style) return "outdated";
  const entries = Object.entries(patch.files);
  if (entries.every(([file, hashes]) => style.files[file]?.base_hash === hashes.patched_hash)) return "merged";
  if (entries.some(([file, hashes]) => style.files[file]?.base_hash !== hashes.base_hash)) return "outdated";
  return "active";
}

/**
 * Bundle dùng thử bản vá cho một style: YAML skill và skill rút gọn của learning được
 * dựng lại từ dữ liệu đã vá (đúng như bundle sẽ có sau khi bản vá vào repo).
 */
export function bundleWithPatch(bundle, patch) {
  if (!patch) return bundle;
  if (patchStatus(bundle, patch) !== "active") throw new Error("Bản vá không còn khớp với style trong bản build này.");
  const { mode, style } = patch;
  const patched = applyChanges(bundle, filesData(bundle, mode, style), patch.changes);
  const base = bundle.styles[mode][style];
  const files = { ...base.files };
  for (const [file, data] of Object.entries(patched)) files[file] = { ...files[file], yaml: safeDump(data) };
  const compact = {};
  const keys = new Set(bundle.learning.compact_skill_keys);
  const pick = (skill) => Object.fromEntries(Object.entries(skill).filter(([key]) => keys.has(key)));
  for (const { file, stageId, data } of styleSkills(bundle, mode, style)) compact[stageId] = pick(patched[file] || data);
  compact.editorial_learning = pick(tagFloats(bundle.learning.skill_data, bundle.learning.skill_float_paths));
  const styleEntry = { ...base, files, learning_compact_skills_yaml: safeDump(compact) };
  return { ...bundle, styles: { ...bundle.styles, [mode]: { ...bundle.styles[mode], [style]: styleEntry } } };
}

/** Tóm tắt bản vá để ghi vào run (đủ để dựng lại bundle dùng thử khi mở lại run). */
export function runPatchRecord(patch) {
  return { id: patch.id, mode: patch.mode, style: patch.style, files: patch.files, changes: patch.changes };
}

/** Chuỗi hiển thị cho một vị trí trong file: writing_agent.yaml › rules › 3. */
export function describePath(change) {
  return [change.file, ...change.path.map(String)].join(" › ");
}

export class StylePatchError extends Error {
  constructor(message, code, { apiCalled = false, detail = "" } = {}) {
    super(message);
    this.name = "StylePatchError";
    this.code = code;
    this.apiCalled = apiCalled;
    this.detail = detail;
  }
}

/**
 * Gọi model đề xuất bản vá từ gợi ý tinh chỉnh, rồi review từng thay đổi trên skill gốc.
 * Không áp và không lưu gì: người viết duyệt trước (AC2).
 * @returns {summary, changes, review, telemetry}
 */
export async function proposeStylePatch({ bundle, mode, style, suggestions, client, signal, onText }) {
  if (!client || typeof client.json !== "function") throw new StylePatchError("Không gọi được Claude trong lần mở này.", "no_client");
  if (!pyStrip(suggestions || "")) throw new StylePatchError("Chưa có gợi ý tinh chỉnh để chuyển thành bản vá.", "no_suggestions");
  const modelConfig = { ...bundle.models.learning.style_patch };
  const prompt = buildStylePatchPrompt({ bundle, mode, style, suggestions });
  const telemetry = { stage_id: "style_patch", model: modelConfig.model, effort: modelConfig.effort, status: "failed", api_called: false };
  const started = Date.now();
  let response;
  try {
    response = await client.json({ prompt, modelConfig, stageId: "style_patch", signal, onText });
  } catch (error) {
    telemetry.duration_ms = Date.now() - started;
    telemetry.api_called = Boolean(error && error.apiCalled);
    telemetry.error_code = (error && error.code) || null;
    if (error && error.code === "cancelled") throw new StylePatchError("Đã dừng theo yêu cầu.", "cancelled", { apiCalled: telemetry.api_called });
    if (error && error.code === "invalid_json") throw new StylePatchError("Claude trả về bản vá sai định dạng. Hãy thử lại.", "invalid_model_output", { apiCalled: true, detail: error.message });
    throw new StylePatchError(`Không gọi được Claude: ${(error && error.message) || error}`, "model_unavailable", { apiCalled: telemetry.api_called });
  }
  telemetry.duration_ms = Date.now() - started;
  telemetry.api_called = true;
  telemetry.model_applied = response.modelApplied ?? null;
  let proposal;
  try {
    proposal = parseProposal(bundle, response.value);
  } catch (error) {
    telemetry.error_code = "invalid_model_output";
    throw new StylePatchError("Claude trả về bản vá sai định dạng. Hãy thử lại.", "invalid_model_output", { apiCalled: true, detail: error.message });
  }
  telemetry.status = "completed";
  const review = reviewChanges(bundle, filesData(bundle, mode, style), proposal.changes);
  return { summary: proposal.summary, changes: proposal.changes, review, telemetry };
}
