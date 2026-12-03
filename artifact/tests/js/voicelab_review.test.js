// ART-8.2: Voice Lab bước 1–2 trong Artifact: tóm tắt mẫu, loại evidence, lưu hồ sơ nháp.
// Không gọi model thật: client giả trả payload cố định.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createRunRepository } from "../../src/core/repository.js";
import { analyzeSamples } from "../../src/vl/analyzer.js";
import { applyEvidenceDecisions, evidenceByDimension, MAX_SAMPLES, rejectionText, summarizeSamples, USER_REJECTED } from "../../src/vl/review.js";
import { createFakeDb } from "./fake_db.js";
import { loadBundle } from "./helpers.js";

const SAMPLES = ["Sáng nay mưa phùn. Không vội gì cả.", "Chiều qua chợ, mùi rau thơm và tiếng rao lẫn vào nhau.", "Tối hỏi: hôm nay mình có ở đây không?"];

const PAYLOAD = {
  dna: {
    tone: { description: "Điềm tĩnh.", strength: 0.7, do: [], avoid: [] },
    sensory_density: { description: "Giàu giác quan.", strength: 0.8, do: [], avoid: [] },
  },
  evidence: [
    { sample_id: "sample_1", dimension: "tone", claim: "Bình thản.", exact_quote: "Không vội gì cả.", stance: "support" },
    { sample_id: "sample_3", dimension: "tone", claim: "Tự hỏi.", exact_quote: "hôm nay mình có ở đây không?", stance: "support" },
    { sample_id: "sample_2", dimension: "sensory_density", claim: "Mùi và âm thanh.", exact_quote: "mùi rau thơm và tiếng rao", stance: "support" },
    { sample_id: "sample_2", dimension: "tone", claim: "Bịa.", exact_quote: "không có trong mẫu", stance: "support" },
  ],
  warnings: [],
};

function ids() {
  let n = 0;
  return () => `ev-${++n}`;
}

async function analyzed(bundle) {
  const client = { json: async ({ modelConfig }) => ({ value: structuredClone(PAYLOAD), modelApplied: modelConfig.model }) };
  return analyzeSamples({ bundle, samples: SAMPLES, client, newId: ids(), now: new Date("2026-12-03T00:00:00Z") });
}

test("summarizeSamples: số mẫu, số lần gọi, chặn khi rỗng hoặc quá nhiều", () => {
  const bundle = loadBundle();
  const empty = summarizeSamples(bundle, [{ name: "", text: "  " }]);
  assert.match(empty.blocker, /ít nhất một mẫu/);
  const few = summarizeSamples(bundle, [{ name: "a", text: SAMPLES[0] }]);
  assert.deepEqual([few.usable, few.calls, few.routing, few.blocker], [1, 1, "single_pass", null]);
  assert.match(few.warning, /ít nhất 3 mẫu/);
  const ok = summarizeSamples(bundle, SAMPLES.map((text) => ({ name: "", text })));
  assert.equal(ok.warning, null);
  assert.ok(ok.words > 10);
  const many = summarizeSamples(bundle, Array.from({ length: MAX_SAMPLES + 1 }, () => ({ name: "", text: "x" })));
  assert.match(many.blocker, /Tối đa 10 mẫu/);
  // Mẫu rất dài: chia lô rồi tổng hợp (nhiều lần gọi).
  const long = "Một câu khá dài để lấp ngân sách token của Voice Lab. ".repeat(4000);
  const multi = summarizeSamples(bundle, [{ name: "", text: long }, { name: "", text: long }], { maxPromptBytes: 64 * 1024 });
  assert.equal(multi.routing, "multi_pass");
  assert.ok(multi.calls >= 3);
});

test("applyEvidenceDecisions: loại evidence chỉ tính lại chiều bị đổi, không sửa bản phân tích", async () => {
  const bundle = loadBundle();
  const result = await analyzed(bundle);
  const original = structuredClone(result.profile);
  assert.equal(result.profile.status, "draft");
  assert.equal(result.profile.evidence.length, 3);
  assert.equal(applyEvidenceDecisions(bundle, result.profile, [], { sampleCount: 3 }).confidence, result.profile.confidence);

  const toneId = result.profile.evidence.find((c) => c.dimension === "tone").id;
  const current = applyEvidenceDecisions(bundle, result.profile, [toneId], { sampleCount: 3, now: new Date("2026-12-03T01:00:00Z") });
  assert.deepEqual(result.profile, original, "bản phân tích giữ nguyên");
  assert.equal(current.evidence.length, 2);
  const userRejected = current.rejected_evidence.filter((c) => c.rejection_reason === USER_REJECTED);
  assert.deepEqual(userRejected.map((c) => [c.id, c.status]), [[toneId, "rejected"]]);
  assert.ok(current.dna.tone.confidence < original.dna.tone.confidence);
  assert.ok(!current.dna.tone.evidence_ids.includes(toneId));
  assert.deepEqual(current.dna.sensory_density, original.dna.sensory_density, "chiều không đổi giữ nguyên");
  assert.notEqual(current.confidence, original.confidence);
  assert.equal(current.status, "draft");

  const grouped = evidenceByDimension(bundle, result.profile, [toneId]);
  const tone = grouped.dimensions.find((d) => d.dimension === "tone");
  assert.equal(tone.label, bundle.voice_lab.dimension_labels.tone);
  assert.deepEqual(tone.claims.map((c) => c.user_rejected), [true, false]);
  assert.deepEqual(tone.model_rejected.map((c) => c.rejection_reason), ["quote_not_exact"]);
  assert.equal(grouped.dimensions.length, bundle.voice_lab.dimensions.length);
  assert.equal(rejectionText("quote_not_exact"), "trích dẫn không khớp nguyên văn mẫu");
  assert.equal(rejectionText(USER_REJECTED), "người viết loại");
});

test("repository: hồ sơ Voice Lab nằm ở data/users/<id>/voicelab/drafts, mẫu ghi đè và xóa phần thừa", async () => {
  const storage = new Map();
  const db = createFakeDb({ storage });
  const repo = createRunRepository({ db, userId: "u_test", randomHex: () => "abcd", clock: () => new Date("2026-12-03T01:02:03Z") });
  const draft = { schema: 1, id: null, name: "A", mode: "deep", created_at: "t", updated_at: "2026-12-03T01:02:03Z", sample_count: 3, status: "draft", analysis: null, rejected_ids: [], last_error: null };
  const id = await repo.createVoiceDraft(draft);
  assert.equal(id, "vl_20261203_010203_000000_abcd");
  assert.equal(draft.id, id);
  await repo.saveVoiceSamples(id, SAMPLES.map((text, i) => ({ name: `m${i}`, text })));
  await repo.saveVoiceSamples(id, [{ name: "chỉ một", text: SAMPLES[1] }]);
  const keys = [...storage.keys()].filter((k) => k.includes("voicelab")).sort();
  assert.deepEqual(keys, [`data/users/u_test/voicelab/drafts/${id}`, `data/users/u_test/voicelab/drafts/${id}/samples/s01`]);
  draft.rejected_ids = ["x"];
  await repo.saveVoiceDraft(draft);
  const loaded = await repo.loadVoiceDraft(id);
  assert.deepEqual(loaded.draft.rejected_ids, ["x"]);
  assert.deepEqual(loaded.samples, [{ index: 0, name: "chỉ một", text: SAMPLES[1] }]);
  assert.equal(await repo.loadVoiceDraft("khong_co"), null);
  const listed = await repo.listVoiceDrafts();
  assert.deepEqual(listed.map((d) => d.id), [id]);
  // ID đã tồn tại: thử ID khác.
  const second = await createRunRepository({ db, userId: "u_test", randomHex: (() => { let n = 0; return () => (n++ ? "ef01" : "abcd"); })(), clock: () => new Date("2026-12-03T01:02:03Z") }).createVoiceDraft({ ...draft, id: null });
  assert.equal(second, "vl_20261203_010203_000000_ef01");
});
