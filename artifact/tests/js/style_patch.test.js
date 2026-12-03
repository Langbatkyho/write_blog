// ART-5.1: bản vá style có duyệt. Khớp từng byte với engine/style_patch.py và PyYAML.
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildStepPrompt } from "../../src/core/prompt.js";
import { safeDump, stableSkillHash, tagFloats } from "../../src/core/pyyaml.js";
import {
  applyChanges,
  buildPatch,
  buildStylePatchPrompt,
  bundleWithPatch,
  parseProposal,
  patchStatus,
  patchZipFiles,
  proposeStylePatch,
  reviewChanges,
} from "../../src/core/style_patch.js";
import { loadBundle, loadGolden } from "./helpers.js";

const golden = loadGolden("style_patch.json");
const synthetic = () => ({ "a.yaml": tagFloats(golden.synthetic.data["a.yaml"], golden.synthetic.float_paths) });
const defaults = (change) => ({ before: null, value: null, ...change });

test("YAML skill của bundle dựng lại đúng từng byte và đúng hash", async () => {
  const bundle = loadBundle();
  let count = 0;
  for (const styles of Object.values(bundle.styles)) {
    for (const style of Object.values(styles)) {
      for (const [file, entry] of Object.entries(style.files)) {
        const data = tagFloats(entry.data, entry.float_paths);
        assert.equal(safeDump(data), entry.yaml, file);
        assert.equal(await stableSkillHash(data), entry.base_hash, file);
        count += 1;
      }
    }
  }
  assert.ok(count >= 30);
  assert.equal(safeDump(tagFloats(bundle.learning.skill_data, bundle.learning.skill_float_paths)), bundle.learning.skill_yaml);
});

test("safeDump khớp PyYAML với chuỗi khó (fuzz)", () => {
  for (const item of golden.yaml_fuzz) assert.equal(safeDump(item.data), item.yaml);
});

test("review và apply khớp golden", async () => {
  const bundle = loadBundle();
  const changes = golden.review_cases.map(defaults);
  assert.deepEqual(reviewChanges(bundle, synthetic(), changes), golden.review_results);
  const patched = applyChanges(bundle, synthetic(), golden.apply_case.map(defaults));
  for (const [file, data] of Object.entries(patched)) {
    assert.equal(safeDump(data), golden.apply_yaml[file]);
    assert.equal(await stableSkillHash(data), golden.apply_hash[file]);
  }
  assert.throws(() => applyChanges(bundle, synthetic(), [defaults({ file: "a.yaml", path: ["purpose"], op: "replace", before: "sai", value: "x", reason: "r", source: "s" })]), /không hợp lệ/);
});

test("prompt đề xuất bản vá khớp golden", () => {
  const bundle = loadBundle();
  const { mode, style, suggestions, prompt } = golden.real;
  assert.equal(buildStylePatchPrompt({ bundle, mode, style, suggestions }), prompt);
});

test("parseProposal: schema fail-closed, điền mặc định", () => {
  const bundle = loadBundle();
  const value = parseProposal(bundle, { summary: "s", changes: [{ file: "a.yaml", path: ["rules", 0], op: "add", value: "x", reason: "r", source: "s" }] });
  assert.equal(value.changes[0].before, null);
  assert.throws(() => parseProposal(bundle, { summary: "s", changes: [], extra: 1 }));
  assert.throws(() => parseProposal(bundle, { summary: "s", changes: [{ file: "a", path: [true], op: "add", reason: "r", source: "s" }] }));
  assert.throws(() => parseProposal(bundle, { summary: "s", changes: [{ file: "a", path: [], op: "rewrite", reason: "r", source: "s" }] }));
});

test("bản vá thật: hash, bundle dùng thử và prompt sau khi vá khớp Python", async () => {
  const bundle = loadBundle();
  const { mode, style, changes } = golden.real;
  const patch = await buildPatch({ bundle, mode, style, summary: "Thử", changes: changes.map(defaults), source: { run_id: "r1", learning_id: "l1" }, now: new Date("2026-12-03T01:02:03Z") });
  assert.deepEqual(patch.files, golden.real.files);
  assert.equal(patch.id, "20261203_010203_000000_deep_reflective");
  assert.equal(patchStatus(bundle, patch), "active");

  const trial = bundleWithPatch(bundle, patch);
  for (const [file, text] of Object.entries(golden.real.patched_yaml)) assert.equal(trial.styles[mode][style].files[file].yaml, text);
  assert.equal(trial.styles[mode][style].learning_compact_skills_yaml, golden.real.learning_compact_skills_yaml);
  assert.equal(bundle.styles[mode][style].files["writing_agent.yaml"].yaml !== trial.styles[mode][style].files["writing_agent.yaml"].yaml, true);
  assert.notEqual(bundle.styles[mode][style].learning_compact_skills_yaml, golden.real.learning_compact_skills_yaml, "bundle gốc không bị đổi");

  const step = bundle.workflows[mode].definition.steps.find((s) => s.id === "writing_agent");
  const promptText = buildStepPrompt(bundle.workflows[mode].definition, step, trial.styles[mode][style].files["writing_agent.yaml"].yaml, "x", { handoffs: {}, artifacts: {} });
  assert.ok(promptText.includes("Giữ giọng tác giả: không thêm ý mới."));

  const files = patchZipFiles(bundle, patch);
  assert.deepEqual(Object.keys(files), ["style_patch.json", "skills/deep/reflective/editor_agent.yaml", "skills/deep/reflective/writing_agent.yaml"]);
  assert.equal(files["skills/deep/reflective/writing_agent.yaml"], golden.real.patched_yaml["writing_agent.yaml"]);
  assert.equal(JSON.parse(files["style_patch.json"]).source.origin, "artifact");

  // Bản vá đã vào repo: bundle mới có base_hash = patched_hash → "merged"; skill đổi khác → "outdated".
  const merged = structuredClone(bundle);
  for (const [file, hashes] of Object.entries(patch.files)) merged.styles[mode][style].files[file].base_hash = hashes.patched_hash;
  assert.equal(patchStatus(merged, patch), "merged");
  const outdated = structuredClone(bundle);
  outdated.styles[mode][style].files["writing_agent.yaml"].base_hash = "0".repeat(64);
  assert.equal(patchStatus(outdated, patch), "outdated");
  assert.throws(() => bundleWithPatch(outdated, patch), /không còn khớp/);
});

test("proposeStylePatch: gọi đúng stage/model, review từng thay đổi, lỗi JSON fail-closed", async () => {
  const bundle = loadBundle();
  const { createSampleClient } = await import("../../src/core/client_sample.js");
  const writer = bundle.styles.deep.reflective.files["writing_agent.yaml"].data;
  const proposal = {
    summary: "Hai thay đổi.",
    changes: [
      { file: "writing_agent.yaml", path: ["supreme_rule"], op: "replace", before: writer.supreme_rule, value: "Mới.\n", reason: "r", source: "s" },
      { file: "writing_agent.yaml", path: ["name"], op: "replace", before: "writing_agent", value: "x", reason: "r", source: "s" },
    ],
  };
  const seen = [];
  const sample = async (prompt, options) => {
    seen.push({ prompt, options });
    return { text: "```json\n" + JSON.stringify(proposal) + "\n```", modelApplied: options.model };
  };
  const result = await proposeStylePatch({ bundle, mode: "deep", style: "reflective", suggestions: "- Giữ giọng.", client: createSampleClient(sample) });
  assert.equal(seen[0].options.model, bundle.models.learning.style_patch.model);
  assert.equal(seen[0].options.effort, bundle.models.learning.style_patch.effort);
  assert.deepEqual(result.review.map((r) => r.code), [null, "protected_key"]);
  assert.equal(result.telemetry.status, "completed");

  const broken = createSampleClient(async () => ({ text: "không phải json" }));
  await assert.rejects(proposeStylePatch({ bundle, mode: "deep", style: "reflective", suggestions: "x", client: broken }), { code: "invalid_model_output" });
  const truncated = createSampleClient(async () => ({ text: "{", truncated: true }));
  await assert.rejects(proposeStylePatch({ bundle, mode: "deep", style: "reflective", suggestions: "x", client: truncated }), { code: "invalid_model_output" });
  const wrongShape = createSampleClient(async () => ({ text: JSON.stringify({ summary: 1, changes: [] }) }));
  await assert.rejects(proposeStylePatch({ bundle, mode: "deep", style: "reflective", suggestions: "x", client: wrongShape }), { code: "invalid_model_output" });
  await assert.rejects(proposeStylePatch({ bundle, mode: "deep", style: "reflective", suggestions: "  ", client: broken }), { code: "no_suggestions" });
});
