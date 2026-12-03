// Voice Lab bước 1–2 trong Artifact (ART-8.2): kiểm tra mẫu văn trước khi phân tích, và
// cho người viết loại/khôi phục từng evidence sau khi phân tích. Hàm thuần.
//
// Bổ sung so với Streamlit (bước 2 ở Python chỉ để xem): evidence do người viết loại được
// chuyển sang rejected_evidence với lý do "user_rejected"; chỉ những chiều có evidence bị loại
// mới được tính lại confidence bằng chính công thức build_voice_dna, coi mọi evidence từng có
// của chiều đó (còn lại + bị loại) là số evidence model đã trả. Chưa loại gì thì hồ sơ giữ
// nguyên kết quả phân tích.
import { countWords } from "../core/parser.js";
import { pyStrip } from "../core/pycompat.js";
import { buildVoiceDna, planAnalysis, prepareSamples, DEFAULT_MAX_PROMPT_BYTES } from "./analyzer.js";
import { clone, computeProfileConfidence, isoNow, VoiceLabError } from "./models.js";

export const MAX_SAMPLES = 10;
export const RECOMMENDED_MIN_SAMPLES = 3;
export const USER_REJECTED = "user_rejected";

/**
 * Tóm tắt mẫu văn trước khi phân tích: số mẫu dùng được, số từ, số lần gọi Claude dự kiến,
 * và lý do không phân tích được (nếu có).
 * @param samples [{name, text}]
 */
export function summarizeSamples(bundle, samples, { maxPromptBytes = DEFAULT_MAX_PROMPT_BYTES } = {}) {
  const usable = samples.filter((sample) => pyStrip(sample.text || ""));
  const words = usable.reduce((sum, sample) => sum + countWords(sample.text), 0);
  const summary = { usable: usable.length, words, calls: 0, routing: null, blocker: null, warning: null };
  if (!usable.length) {
    summary.blocker = "Cần ít nhất một mẫu bài viết không rỗng.";
    return summary;
  }
  if (usable.length > MAX_SAMPLES) {
    summary.blocker = `Tối đa ${MAX_SAMPLES} mẫu cho một hồ sơ; hãy bỏ bớt hoặc tách thành nhiều hồ sơ.`;
    return summary;
  }
  if (usable.length < RECOMMENDED_MIN_SAMPLES) summary.warning = `Nên có ít nhất ${RECOMMENDED_MIN_SAMPLES} mẫu; ít mẫu thì confidence bị giới hạn thấp.`;
  const vl = bundle.voice_lab;
  try {
    const prepared = prepareSamples(samples.map((sample) => sample.text || ""));
    const plan = planAnalysis(prepared, {
      consts: vl.analysis,
      dimensions: vl.dimensions,
      schemaText: vl.schema_texts.analysis_payload,
      tokenBudget: Math.floor(vl.analysis.default_context_tokens * vl.analysis.input_budget_ratio),
      maxPromptBytes,
    });
    summary.routing = plan.routing;
    summary.calls = plan.routing === "single_pass" ? 1 : plan.batches.length + 1;
  } catch (error) {
    if (!(error instanceof VoiceLabError)) throw error;
    summary.blocker = error.userMessage;
  }
  return summary;
}

/**
 * Hồ sơ hiện hành = kết quả phân tích + các evidence người viết đã loại.
 * @param analysisProfile  profile do analyzeSamples trả (không bị sửa)
 * @param rejectedIds      id các evidence người viết loại
 * @param sampleCount      số mẫu đã phân tích (trần confidence theo số mẫu)
 */
export function applyEvidenceDecisions(bundle, analysisProfile, rejectedIds, { sampleCount, now = null } = {}) {
  const dimensions = bundle.voice_lab.dimensions;
  const profile = clone(analysisProfile);
  const removed = new Set(rejectedIds || []);
  const userRejected = profile.evidence.filter((claim) => removed.has(claim.id));
  if (!userRejected.length) return profile;
  const active = profile.evidence.filter((claim) => !removed.has(claim.id));
  const rejected = [...profile.rejected_evidence, ...userRejected.map((claim) => ({ ...claim, status: "rejected", rejection_reason: USER_REJECTED }))];
  const changed = new Set(userRejected.map((claim) => claim.dimension));
  const returned = {};
  for (const claim of [...active, ...rejected]) returned[claim.dimension] = (returned[claim.dimension] || 0) + 1;
  const rebuilt = buildVoiceDna(profile.dna, active, rejected, returned, sampleCount, dimensions);
  for (const dimension of changed) profile.dna[dimension] = rebuilt[dimension];
  profile.evidence = active;
  profile.rejected_evidence = rejected;
  profile.confidence = computeProfileConfidence(profile, dimensions);
  profile.updated_at = isoNow(now);
  return profile;
}

/** Evidence theo từng chiều (thứ tự chiều của bundle) và evidence bị loại không thuộc chiều nào. */
export function evidenceByDimension(bundle, analysisProfile, rejectedIds) {
  const removed = new Set(rejectedIds || []);
  const { dimensions, dimension_labels: labels } = bundle.voice_lab;
  return {
    dimensions: dimensions.map((dimension) => ({
      dimension,
      label: labels[dimension] || dimension,
      claims: analysisProfile.evidence.filter((claim) => claim.dimension === dimension).map((claim) => ({ ...claim, user_rejected: removed.has(claim.id) })),
      model_rejected: analysisProfile.rejected_evidence.filter((claim) => claim.dimension === dimension),
    })),
    other_rejected: analysisProfile.rejected_evidence.filter((claim) => !dimensions.includes(claim.dimension)),
  };
}

const REJECTION_TEXT = {
  unknown_dimension: "chiều không tồn tại",
  unknown_sample_id: "không rõ thuộc mẫu nào",
  empty_quote: "không có trích dẫn",
  quote_not_exact: "trích dẫn không khớp nguyên văn mẫu",
  [USER_REJECTED]: "người viết loại",
};

export function rejectionText(reason) {
  return REJECTION_TEXT[reason] || reason || "";
}
