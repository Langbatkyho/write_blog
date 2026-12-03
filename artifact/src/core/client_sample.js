// Client gọi Claude qua capability `sample` của Artifact, cùng giao diện với
// client_fake.js. Hàm `sample` được truyền vào (lấy bằng claude.use("sample")
// ở tầng UI), nên module này không chạm window.claude và test được bằng Node.

export const MAX_PROMPT_BYTES = 262144;

// Lỗi xảy ra sau khi Claude đã thật sự xử lý yêu cầu. Các mã còn lại (không
// cho phép, quá giới hạn, request sai...) bị chặn trước khi tới Claude.
const REACHED_CLAUDE = new Set(["refused", "empty_completion"]);

function normalizeError(error) {
  const code = (error && error.code) || "upstream_error";
  const text = error && typeof error.text === "string" && error.text ? error.text : null;
  return {
    code,
    message: (error && error.message) || String(error),
    text,
    // Có chữ trả về một phần nghĩa là lời gọi đã tới Claude.
    apiCalled: REACHED_CLAUDE.has(code) || Boolean(text),
  };
}

/** Đọc JSON model trả về (cho phép bọc trong ```json); lỗi mang mã invalid_json. */
export function parseJsonText(text) {
  let body = String(text || "").trim();
  const fence = /^```(?:json)?[ \t]*\n([\s\S]*)\n```\s*$/.exec(body);
  if (fence) body = fence[1];
  try {
    return JSON.parse(body);
  } catch (error) {
    throw { code: "invalid_json", message: `Model không trả về JSON hợp lệ: ${error.message}`, apiCalled: true };
  }
}

export function createSampleClient(sample) {
  if (typeof sample !== "function") throw new Error("Cần hàm sample của Artifact.");
  const client = {
    describe() {
      return { provider: "claude-sample", apiCapable: true };
    },
    async call({ prompt, modelConfig, signal, onText }) {
      const bytes = new TextEncoder().encode(prompt).length;
      if (bytes > MAX_PROMPT_BYTES) {
        throw { code: "prompt_too_large", message: `Prompt ${bytes} byte vượt giới hạn ${MAX_PROMPT_BYTES}.`, apiCalled: false };
      }
      try {
        const result = await sample(prompt, {
          model: modelConfig.model,
          modelTier: modelConfig.model_tier,
          effort: modelConfig.effort,
          cache: false,
          signal,
          onText: onText ? ({ text }) => onText({ text }) : undefined,
        });
        return {
          text: result.text,
          modelApplied: result.modelApplied || null,
          tierApplied: result.modelTierApplied || null,
          truncated: Boolean(result.truncated),
        };
      } catch (error) {
        throw normalizeError(error);
      }
    },
    /** Gọi model và đọc JSON (Voice Lab, bản vá style). Bản bị cắt coi như JSON lỗi. */
    async json({ prompt, modelConfig, signal, onText }) {
      const result = await client.call({ prompt, modelConfig, signal, onText });
      if (result.truncated) throw { code: "invalid_json", message: "Phản hồi bị cắt giữa chừng.", apiCalled: true };
      return { value: parseJsonText(result.text), modelApplied: result.modelApplied, tierApplied: result.tierApplied, truncated: false };
    },
  };
  return client;
}
