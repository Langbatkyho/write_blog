// Lưu lịch sử run vào capability `db` của Artifact. `db` được truyền vào (DI),
// nên module này không chạm window.claude và test được bằng db giả.
//
// Đường dẫn (theo quy tắc chẵn/lẻ phân đoạn của db):
//   data/users/<uid>/blog                       document của tác giả
//   data/users/<uid>/blog/runs/<runId>          một lần chạy
//   data/users/<uid>/blog/runs/<runId>/stages/<stageId>
//   data/users/<uid>/blog/runs/<runId>/production/current     bản cuối của người viết
//   data/users/<uid>/blog/runs/<runId>/learning/<learningId>  một vòng học
//   data/users/<uid>/blog/ab/<abId>                           một phiên so sánh A/B
//   data/users/<uid>/blog/patches/<patchId>                   một bản vá style đã duyệt (ART-5.1)
//   data/users/<uid>/settings                                 cấu hình model riêng của người dùng
//   data/users/<uid>/voicelab/drafts/<draftId>                hồ sơ giọng văn nháp (ART-8.2)
//   data/users/<uid>/voicelab/drafts/<draftId>/samples/<sNN>  một mẫu văn của hồ sơ nháp
// Vùng data/users/<uid>/ là riêng tư với từng người xem, kể cả với chủ Artifact.
import { newRunId, serializeRunDoc, serializeStageDoc, utcStamp } from "./run_record.js";

export const MAX_DOC_BYTES = 256 * 1024;

export class RepositoryError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = "RepositoryError";
    this.code = code;
  }
}

function defaultHex(length) {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, length);
}

function checkSize(what, doc) {
  const bytes = new TextEncoder().encode(JSON.stringify(doc)).length;
  if (bytes > MAX_DOC_BYTES) throw new RepositoryError(`${what} quá lớn để lưu (${bytes} byte > 256 KiB).`, "too_large");
}

/**
 * @param db      namespace `db` (claude.use("db")) hoặc db giả
 * @param userId  kết quả `await user.id()`; null nghĩa là không có vùng riêng
 */
export function createRunRepository({ db, userId, randomHex, clock = () => new Date() }) {
  if (!db || !userId) throw new RepositoryError("Không có vùng lưu trữ riêng cho tài khoản này.");
  const blog = db.doc(`data/users/${userId}/blog`);
  const runs = blog.collection("runs");
  const abSessions = blog.collection("ab");
  const patches = blog.collection("patches");
  const settingsDoc = db.doc(`data/users/${userId}/settings`);
  const voiceDrafts = db.doc(`data/users/${userId}/voicelab`).collection("drafts");
  // Mọi lệnh ghi đi qua một hàng đợi: không bao giờ có hai lệnh ghi chồng nhau.
  let queue = Promise.resolve();
  const enqueue = (task) => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  return {
    /** Tạo document cho run mới với Run ID chưa tồn tại; gán run.id. */
    createRun(run, extras = {}) {
      return enqueue(async () => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const id = newRunId({ mode: run.mode, style: run.style, now: clock(), randomHex });
          const ref = runs.doc(id);
          if ((await ref.get()).exists) continue;
          run.id = id;
          const doc = serializeRunDoc(run, { ...extras, now: clock() });
          checkSize("Lần chạy", doc);
          await ref.set(doc);
          run.persisted = true;
          return id;
        }
        throw new RepositoryError("Không tạo được Run ID duy nhất sau 5 lần thử.", "id_collision");
      });
    },

    /** Lưu kết quả một stage rồi cập nhật document của run (checkpoint). */
    saveStage(run, stageId, extras = {}) {
      return enqueue(async () => {
        const result = run.results[stageId];
        if (!run.id || !result) throw new RepositoryError("Run chưa được tạo hoặc stage chưa có kết quả.");
        const stageDoc = serializeStageDoc(result);
        checkSize(`Bước ${stageId}`, stageDoc);
        await runs.doc(run.id).collection("stages").doc(stageId).set(stageDoc);
        await runs.doc(run.id).set(serializeRunDoc(run, { ...extras, now: clock() }));
      });
    },

    /** Cập nhật riêng document của run (ví dụ sau khi xóa các bước để chạy lại). */
    saveRun(run, extras = {}) {
      return enqueue(() => runs.doc(run.id).set(serializeRunDoc(run, { ...extras, now: clock() })));
    },

    /** Xóa document của các stage từ `index` trở đi, trước khi chạy lại. */
    deleteStagesFrom(run, index) {
      return enqueue(async () => {
        for (const id of run.stageIds.slice(index)) {
          await runs.doc(run.id).collection("stages").doc(id).delete();
        }
      });
    },

    /** Lưu bản cuối (production) của người viết cho run. */
    saveProduction(run, text) {
      return enqueue(async () => {
        const doc = { schema: 1, text, updated_at: clock().toISOString() };
        checkSize("Bản cuối", doc);
        await runs.doc(run.id).collection("production").doc("current").set(doc);
      });
    },

    /** Bản cuối đã lưu của run, hoặc null. */
    async loadProduction(runId) {
      const snapshot = await runs.doc(runId).collection("production").doc("current").get();
      return snapshot.exists ? snapshot.data().text : null;
    },

    /** Lưu kết quả một vòng học (báo cáo, gợi ý, telemetry). */
    saveLearning(run, session) {
      return enqueue(async () => {
        const doc = { schema: 1, ...session };
        checkSize("Kết quả học", doc);
        await runs.doc(run.id).collection("learning").doc(session.id).set(doc);
      });
    },

    /** Các vòng học của run, mới nhất trước. */
    async listLearning(runId, limit = 20) {
      const snapshot = await runs.doc(runId).collection("learning").orderBy("created_at", "desc").limit(limit).get();
      return snapshot.docs.map((doc) => {
        const { schema, ...session } = doc.data();
        return session;
      });
    },

    /** Cấu hình model riêng đã lưu, hoặc null. */
    async loadSettings() {
      const snapshot = await settingsDoc.get();
      return snapshot.exists ? snapshot.data() : null;
    },

    /** Lưu cấu hình model riêng (ghi đè so với bảng trong repo). */
    saveSettings(settings) {
      return enqueue(() => settingsDoc.set({ ...settings, updated_at: clock().toISOString() }));
    },

    /** Lưu một phiên A/B (tạo mới hoặc cập nhật). */
    saveAbSession(session) {
      return enqueue(async () => {
        checkSize("Phiên A/B", session);
        await abSessions.doc(session.id).set(session);
      });
    },

    /** Các phiên A/B gần nhất, mới nhất trước. */
    async listAbSessions(limit = 20) {
      const snapshot = await abSessions.orderBy("created_at", "desc").limit(limit).get();
      return snapshot.docs.map((doc) => doc.data());
    },

    /** Lưu bản vá style đã duyệt; không ghi đè bản vá cùng ID. */
    saveStylePatch(patch) {
      return enqueue(async () => {
        checkSize("Bản vá style", patch);
        const ref = patches.doc(patch.id);
        if ((await ref.get()).exists) throw new RepositoryError("Bản vá cùng ID đã tồn tại; hãy thử lại.", "duplicate");
        await ref.set(patch);
      });
    },

    /** Các bản vá style, mới nhất trước. */
    async listStylePatches(limit = 50) {
      const snapshot = await patches.orderBy("created_at", "desc").limit(limit).get();
      return snapshot.docs.map((doc) => doc.data());
    },

    /** Tạo hồ sơ Voice Lab nháp với ID chưa tồn tại; gán draft.id. */
    createVoiceDraft(draft) {
      return enqueue(async () => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const id = `vl_${utcStamp(clock())}_${(randomHex || defaultHex)(4)}`;
          const ref = voiceDrafts.doc(id);
          if ((await ref.get()).exists) continue;
          draft.id = id;
          checkSize("Hồ sơ Voice Lab", draft);
          await ref.set(draft);
          return id;
        }
        throw new RepositoryError("Không tạo được ID hồ sơ Voice Lab chưa dùng sau 5 lần thử.", "id_collision");
      });
    },

    /** Ghi đè document hồ sơ nháp (mẫu văn lưu riêng). */
    saveVoiceDraft(draft) {
      return enqueue(async () => {
        checkSize("Hồ sơ Voice Lab", draft);
        await voiceDrafts.doc(draft.id).set(draft);
      });
    },

    /** Ghi các mẫu văn của hồ sơ (s01, s02…) và xóa mẫu thừa của lần lưu trước. */
    saveVoiceSamples(draftId, samples) {
      return enqueue(async () => {
        const collection = voiceDrafts.doc(draftId).collection("samples");
        const docs = samples.map((sample, index) => ({ index, name: sample.name || "", text: sample.text || "" }));
        docs.forEach((doc) => checkSize(`Mẫu ${doc.index + 1}`, doc));
        for (const doc of docs) await collection.doc(`s${String(doc.index + 1).padStart(2, "0")}`).set(doc);
        const existing = await collection.get();
        for (const snap of existing.docs) if (snap.data().index >= docs.length) await collection.doc(snap.id).delete();
      });
    },

    /** Các hồ sơ nháp, mới sửa nhất trước. */
    async listVoiceDrafts(limit = 30) {
      const snapshot = await voiceDrafts.orderBy("updated_at", "desc").limit(limit).get();
      return snapshot.docs.map((doc) => doc.data());
    },

    /** {draft, samples} của một hồ sơ nháp, hoặc null. */
    async loadVoiceDraft(id) {
      const snapshot = await voiceDrafts.doc(id).get();
      if (!snapshot.exists) return null;
      const samples = await voiceDrafts.doc(id).collection("samples").get();
      return { draft: snapshot.data(), samples: samples.docs.map((doc) => doc.data()).sort((a, b) => a.index - b.index) };
    },

    /** Các lần chạy gần nhất, mới nhất trước. */
    async listRuns(limit = 50) {
      const snapshot = await runs.orderBy("created_at", "desc").limit(limit).get();
      return snapshot.docs.map((doc) => doc.data());
    },

    /** {runDoc, stageDocs} của một lần chạy, hoặc null nếu không có. */
    async loadRun(id) {
      const snapshot = await runs.doc(id).get();
      if (!snapshot.exists) return null;
      const stages = await runs.doc(id).collection("stages").get();
      return { runDoc: snapshot.data(), stageDocs: stages.docs.map((doc) => doc.data()) };
    },
  };
}
