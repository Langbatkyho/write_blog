# Lịch sử Thay đổi (Changelog)

## ART-8.2: Voice Lab phân tích và duyệt evidence trên Claude Artifact (2026-12-03)

- Trang có nút chuyển "Viết bài | Voice Lab". Nhập tối đa 10 mẫu bằng cách dán hoặc đọc file `.md`/`.txt` ngay trong trình duyệt; tóm tắt số mẫu, số từ, số lần gọi Claude dự kiến.
- Phân tích bằng lõi ART-8.1 (`vl_analysis`, `vl_synthesis` khi chia lô); màn duyệt evidence theo 12 chiều, nút "Loại"/"Khôi phục" lưu ngay, chiều bị đổi được tính lại confidence (`src/vl/review.js`).
- Lưu hồ sơ nháp tại `data/users/<uid>/voicelab/drafts/<id>`, mẫu tại `.../samples/sNN`. JSON lỗi hoặc sai schema: hiện lỗi, giữ hồ sơ nháp, không tạo DNA.
- Test: 3 test JS, 2 kịch bản Playwright. Kiểm chứng: 159 test JS/UI pass; Python 191 pass, 2 test lỗi có sẵn về đường dẫn kiểu Windows. Trang publish lại cùng URL (phiên bản 8, gồm cả ART-5.1).

## ART-5.1: bản vá style có duyệt từ vòng học (2026-12-03)

- Hợp đồng chung `engine/style_patch.py`: model chỉ đề xuất thay đổi nhỏ trên giá trị chuỗi (có `before`, lý do, căn cứ); code kiểm tra từng thay đổi, loại thay đổi sai kèm lý do, áp tất định; zip bản vá; `artifact/apply_style_patch.py` đưa vào repo (kiểm hash, transaction staging). `style_manager.save_style_files` ghi nhiều file trong một transaction.
- Claude Artifact: nút "Đề xuất cập nhật style" sau vòng học (stage `learning.style_patch`, Opus 5.5 · medium), duyệt bằng ô tích, lưu bản vá, tải zip, ô "Bản vá dùng thử" khi chạy mới; bản đã vào repo tự ẩn, bản lỗi thời bị khóa. `core/pyyaml.js` port `yaml.safe_dump` khớp từng byte.
- Streamlit: bỏ "Nâng cấp Phong cách viết" (viết lại cả file, không xem diff, không kiểm `is_protected`); thay bằng đề xuất → tích chọn → xem diff → lưu (style thường) hoặc chỉ tải zip (style được bảo vệ). Sửa lỗi bước 4 khi `user_info` trống.
- Test: `tests/test_style_patch.py` (14), golden `style_patch.json`, 7 test JS, 2 kịch bản Playwright, 2 AppTest Streamlit.

## Claude Artifact: ART-8.1 lõi Voice Lab JS, ART-7 tải file, đóng ART-6.2 (2026-11-15)

- ART-8.1: `artifact/src/vl/` port hàm thuần Voice Lab (prompt, kiểm tra schema fail-closed, chia mẫu theo token và byte, quote nguyên văn, Voice DNA/confidence, phỏng vấn, patch có xác nhận, calibration một chiều, compiler, merge overrides). Golden mới `voicelab_flow.json`; 15 test JS mới. Bundle thêm nhãn chiều, tham số chia mẫu, `schema_texts`.
- ART-7 đổi phạm vi theo quyết định owner: bỏ Gmail; trang có nút "Tải final_blog.md" và "Tải run_log.md" (giống bản trong zip). 3 kịch bản Playwright mới.
- ART-6.2 đóng sau 1 cặp A/B; ADR `docs/2026-11-15-adr-claude-model-table.md` giữ bảng Cân bằng làm mặc định.
- Kiểm chứng: 145 test JS/UI pass; Python 174 pass, 2 test lỗi có sẵn về đường dẫn kiểu Windows. Trang publish lại cùng URL (phiên bản 7).

## Claude Artifact: ART-6.1 cấu hình model riêng và A/B mù (2026-11-15)

- Khung "Model cho từng bước": 4 preset (Cân bằng, Chất lượng tối đa, Nhanh, Mốc Opus 5.5 · medium), chỉnh model/effort từng bước cho workflow, learning và Voice Lab; lưu riêng từng tài khoản tại `data/users/<uid>/settings`; nút về mặc định.
- Mỗi run lưu bảng model lúc tạo, chạy tiếp hoặc chạy lại vẫn đúng cấu hình. Bundle có `model_catalog`; effort giới hạn ở low/medium/high.
- Khung "So sánh A/B mù": chạy cùng input bằng hai cấu hình, nhãn A/B gán ngẫu nhiên, cấu hình chỉ hiện sau khi chốt; phiên lưu tại `blog/ab/<id>`, chạy tiếp được sau gián đoạn.
- Test: 7 case JS mới, 4 kịch bản Playwright mới (127 test JS/UI). Kiểm chứng: 174 test pass; 2 test lỗi có sẵn về đường dẫn kiểu Windows. Trang publish lại cùng URL (phiên bản 6).
- Nghiệm thu: owner chạy một phiên A/B thật (Moment, Cân bằng so với Mốc Opus 5.5 · medium); 12/12 bước đúng model và effort, phiên và hai run được lưu đầy đủ.

## Claude Artifact: ART-5 bản cuối và learning loop (2026-11-14)

- Khung "Bản cuối của bạn" (khởi tạo từ bản nháp AI, lưu vào `db`) và vòng học qua Claude (`editorial_learning`, `workflow_tuning`) hoặc offline; kết quả học gắn nhãn mode/style, tải về được, có trong zip theo bố cục `learning/<mode>/<timestamp>/` của engine.
- `artifact/gen_learning_templates.py` sinh template từ `engine/learning.py`; `core/pydifflib.js` port `difflib` của CPython 3.13 (fuzz 300/300 khớp).
- Kiểm chứng chéo: learning loop offline của engine trên run xuất từ Artifact cho báo cáo giống hệt bản Artifact.
- Test giao diện ổn định hơn: `db` giả dùng `window.name`; sửa hai race. Kiểm chứng: 174 test pass; 2 test lỗi có sẵn về đường dẫn kiểu Windows. Trang publish lại cùng URL (phiên bản 5).

## Claude Artifact: ART-4 lưu trữ và gói clone (2026-11-14)

- Lưu lịch sử run qua capability `db` tại `data/users/<uid>/blog/runs/<runId>`, checkpoint sau mỗi stage; mở lại, chạy tiếp run bị gián đoạn, chạy lại bước lỗi (xóa kết quả cũ của các bước sau).
- Xuất zip theo bố cục thư mục run của engine (`core/export.js`, JSZip 3.10.1 từ cdnjs); engine đọc lại được và chạy được learning loop offline trên đó.
- Tem phiên bản trên trang (`build_id`, commit nguồn); `artifact/CLONE.md` cho đồng đội.
- Test: 13 case JS lưu trữ/xuất, 6 kịch bản Playwright mới với `db` giả, `tests/test_artifact_export.py`. Kiểm chứng: 171 test pass; 2 test lỗi có sẵn về đường dẫn kiểu Windows. Trang publish lại cùng URL.

## Sửa lỗi tách bài Moment khỏi edit log (2026-11-14)

- `engine/workflow_artifacts.py::derive_artifact_file_contents` chỉ nhận tiêu đề kiểu Deep ("Edited Blog", "Edit Log"), trong khi skill Moment khai báo `output.sections: [edited_moment_blog, edit_log]` và model thường đặt tiêu đề theo tên file. Hậu quả: `moment_edited.md` chứa luôn edit log, `edit_log.md` chỉ có dòng "not found" (đã thấy trong run cũ ở `web_runs/`).
- Sửa: nhận thêm tên phần trong `output.sections` và tên file làm tiêu đề, coi gạch dưới và khoảng trắng như nhau (`heading_pattern`); tiêu đề cũ được ưu tiên nên Deep không đổi. Port giống hệt sang `artifact/src/core/artifacts.js`.
- Test: 3 subtest mới trong `tests/test_handoff_parser.py`, 3 case golden mới, 1 test orchestrator JS. Kiểm chứng: 165 test pass; 2 test lỗi có sẵn về đường dẫn kiểu Windows.

## Claude Artifact: ART-3 MVP (2026-11-14)

- Trang một file `artifact/dist/index.html` do `artifact/build_html.py` dựng (bundler tối giản cho các ES module trong `artifact/src`), đã publish tại https://claude.ai/artifact/A4a9RofpD22TCCx6cgWEHT.
- Giao diện `artifact/src/ui/`: form theo mẫu input của engine, chọn mode/style, chạy liền hoặc từng bước, xem chữ đang viết, dừng, chạy lại bước lỗi, model yêu cầu so với model thực chạy, cảnh báo khi bị hạ hạng hoặc bị cắt, sao chép và tải bài.
- Lõi mới: `client_sample.js`, `input.js`, `outputs.js`.
- Test: `artifact/tests/js/mvp_core.test.js` (7 case), `artifact/tests/ui/page.test.js` (15 kịch bản Playwright), `tests/test_artifact_html.py` (bundler).
- Kiểm chứng: **164 test pass**; 2 test lỗi có sẵn về đường dẫn kiểu Windows. Không gọi API; dữ liệu không đổi. Chạy thật trên claude.ai chờ owner nghiệm thu.

## Claude Artifact: ART-2 (2026-11-14)

- Thêm core JS tại `artifact/src/core/` (`contracts`, `context`, `prompt`, `parser`, `artifacts`, `orchestrator`, `client_fake`, `pycompat`): port vòng lặp workflow, chọn context, dựng prompt, parser chặt, đếm từ, tách Edited Blog/Edit Log. Chạy liền, từng bước, chạy lại stage lỗi; dừng bằng AbortSignal.
- Thêm `artifact/tests/js/` (51 case `node --test`) và `tests/test_artifact_js.py` để chạy chúng trong regression; thêm 3 input lấy từ `tests/test_handoff_parser.py` vào golden.
- Kiểm chứng: **152 test pass** (gồm bộ test JS); 2 test lỗi có sẵn về đường dẫn kiểu Windows. Không gọi API; dữ liệu không đổi.

## Claude Artifact: ART-0 và ART-1 (2026-11-14)

- Kế hoạch `docs/2026-11-14-claude-artifact-plan.md`: đưa workflow deep/moment và Voice Lab lên Claude Artifact, mỗi tác giả một bản riêng.
- **ART-0:** spike trên claude.ai (`artifact/spike/`, báo cáo `docs/2026-11-14-art0-spike-report.md`): gọi model theo tên đúng 6/6 trên hai tài khoản; JSON Voice Lab qua Pydantic 3/3, 123/123 quote khớp nguyên văn; ghi/đọc document 256.200 byte.
- **ART-1:**
  - Quy tắc Voice Lab (`.agents/AGENTS.md` §4, `agentic-workflow-architect/SKILL.md`, `architecture-invariants.md`): Voice Lab Python giữ Gemini-only; Voice Lab trong `artifact/` dùng Claude qua `sample` (ngoại lệ D1 được người dùng phê duyệt).
  - Thêm khối `claude:` vào `engine/config.example.yaml` (model/effort theo stage) và contract `artifact/claude_config.py`.
  - Thêm `artifact/build_bundle.py` (bundle tất định, fail-closed) và `artifact/make_golden.py` + `artifact/tests/golden/`.
  - Thêm `tests/test_artifact_bundle.py` (22 test).
- Kiểm chứng: **151 test pass**; 2 test lỗi có sẵn từ trước (đường dẫn kiểu Windows trong `test_workflow_definition_rejects_unsafe_paths` khi chạy trên Linux), không liên quan thay đổi. Không gọi API; `skills/`, `flow/`, `web_runs/` không đổi; `runs/` không tồn tại.

## RULES, SKILL và P0 Modularization (2026-07-27–28)

- Tạo `AGENTS.md` và `.agents/AGENTS.md`, áp dụng cho toàn repository.
- Phân biệt run nghiệp vụ, run cũ, test artifact và ngoại lệ tạm `runs/temp_llm/`; cấm test/dry-run ghi vào `runs/`.
- Tạo skill `.agents/agentic-workflow-architect/` cùng architecture invariants, workflow patterns và refactor checklist.
- Tách UI thành `state.py`, `controllers/`, `views/`; `ui/app.py` chỉ điều phối/render.
- Tách workflow thành contracts, execution, persistence, context, resolution, artifacts và learning; `workflow.py` giữ vai trò facade.
- Tách Voice Lab interview thành routing, profile patch và calibration; `interview.py` giữ compatibility imports.
- Áp dụng Gate A/P0 theo checkpoint nhỏ để workflow luôn sử dụng được nếu dừng vì quota.

## P2 Audit Hardening (2026-07-28)

- Đồng bộ bản đồ module engine/UI với code sau refactor.
- Compiler bỏ fallback `skills/{slug}`; thiếu base chuẩn sẽ fail-fast.
- Token estimator Voice Lab bảo thủ hơn với Unicode và chia chunk theo estimated budget.
- Calibration lưu confidence trước/sau cùng provenance xác nhận A/B.
- Publisher giữ tombstone và trả lỗi có cấu trúc nếu rollback thứ cấp thất bại.
- Kiểm chứng: **124/124 test pass**, 4 parser subtest pass; không gọi API thật; `runs/` bất biến.

## P1 Hardening hoàn tất (2026-07-28)

- **P1.1 UI acceptance:** thêm interaction tests cho 4 tab, đổi mode, Workbench in-memory và Voice Lab 5 bước bằng fake; sửa widget style giữ sai giá trị khi chuyển Deep/Moment.
- **P1.2 Parser/telemetry:** strict parser khóa envelope `Artifact/Handoff` nhưng giữ heading H2 trong bài; Gemini descriptor và request dùng chung model theo stage.
- **P1.3 Style transaction:** save/create/rename validate toàn staging theo Flow–Skill contract; chặn trùng slug/`previous_slugs`; rollback giữ nguyên style cũ.
- **P1.4 Voice Lab migration:** runtime schema v2 fail-closed; v1 chỉ qua migration adapter rõ ràng; profile v2 hiện có vẫn đọc được.
- Kiểm chứng: **120/120 test pass**, 4 parser subtest pass, không API thật, `runs/` giữ nguyên 852 file/1.601.381 byte.
- Checkpoint: `ea7d08d`, `9a003ee`, `bebd980`, `7d2576d`.

## Phiên bản: Gemini 3.5 Flash High Thinking Mode & Profile DNA Extraction (2026-07-27)

- **Kích hoạt Chế độ tư duy High (`thinking_budget=1024`) cho Gemini 3.5 Flash**:
  - Nâng cấp `call_gemini` trong `engine/gemini_client.py` hỗ trợ `thinking_budget: int = 1024` mặc định cho `gemini-3.5-flash`.
  - Tích hợp official SDK `google.genai` với `types.ThinkingConfig(thinking_budget=1024)` kết hợp fallback REST API JSON payload (`thinkingConfig: {"thinkingBudget": 1024}`).
  - Xử lý mã hóa chuẩn Unicode/ASCII (`[OK]`) chống lỗi Windows console encoding.
- **Trích xuất & Cố định Dữ liệu Trung gian Voice Lab (`profile_dna.json`)**:
  - Nâng cấp Step 5 Publish Pipeline trong `ui/app.py`: Tự động xuất file `profile_dna.json` lưu giữ đầy đủ Voice DNA (12 chiều), Evidence Claims (quotes, confidence), câu trả lời phỏng vấn (Interview), và lựa chọn A/B Calibration khi xuất bản style.
  - Khởi tạo và lưu trữ vĩnh viễn [skills/moment/va-natural/profile_dna.json](file:///d:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/skills/moment/va-natural/profile_dna.json) cho phong cách Vân Anh Natural (Moment mode).

## Phiên bản: Voice Lab Schema v2 & Fail-Closed Refactor (2026-07-27)
> **Tham chiếu:** [docs/2026-07-27-voice-lab-refactor-plan-final.md](file:///D:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/docs/2026-07-27-voice-lab-refactor-plan-final.md)

- Chuyển Voice DNA từ 12 chuỗi phẳng sang `DimensionProfile` có strength, confidence, do/avoid, examples, evidence IDs và provenance; reader tương thích v1, writer chỉ ghi v2.
- Tách `prompts.py`/`parser.py`; Gemini trả structured JSON, analyzer fail-closed, quote được xác minh nguyên văn và confidence được tính bằng code.
- Thêm adaptive routing theo token; một sample không chạy synthesis, input lớn mới chia batch.
- Interview giới hạn 3 chiều yếu, dùng patch cần xác nhận; A/B lưu hidden mapping và cập nhật profile thật.
- Compiler dùng base style xác định và full-template overlay, giữ Invariant Contract; override conflict không còn merge giả bằng comment.
- Tách `publisher.py` khỏi UI, triển khai staging/validate/backup/atomic replace/rollback; archive v2 kiểm checksum và migrate v1 an toàn.
- Voice Lab chỉ gọi Gemini API; Antigravity/OpenAI không thuộc runtime Voice Lab.
- Hậu kiểm Claude Opus 4.6:
  - Nới dung sai validate A/B thành `90–165` từ, trong khi prompt vẫn nhắm mục tiêu `100–150`.
  - Gom `compute_profile_confidence()` dùng chung; phân tên `SKILL_LEVEL_INVARIANTS`/`IR_LEVEL_INVARIANTS`; xóa dead branch migration.
  - Chuẩn hóa contract scalar legacy thành object; xóa `prompt`/`style_rules` dư thừa và cấm field ngoài Canonical IR contract.
- Kiểm chứng cuối: 81/81 regression test pass, gồm 37 test Voice Lab; Streamlit AppTest có 0 exception; `compileall` và `git diff --check` đạt.

## Phiên bản: Guided Style Voice Lab V1 & Multi-Style Production Engine (V6.0 Final) (2026-07-26)
> **Tham chiếu kế hoạch phê duyệt:**  
> - [docs/2026-07-26-guided-style-voice-lab-plan-final.md](file:///D:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/docs/2026-07-26-guided-style-voice-lab-plan-final.md)  
> - [docs/2026-07-25-multi-editable-style-upgrade-plan-final.md](file:///D:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/docs/2026-07-25-multi-editable-style-upgrade-plan-final.md)

- **Trình Quản Trị Giọng Văn Guided Style Voice Lab V1 (`engine/voice_lab/`)**:
  - Triển khai trọn vẹn gói 8 module: `models.py`, `analyzer.py`, `interview.py`, `compiler.py`, `overrides.py`, `migration.py`, `archive.py`.
  - Phân tích Voice DNA & Bằng chứng dẫn chứng (Evidence Claims) theo 12 chiều đặc trưng văn phong.
  - Xây dựng ma trận kề Adjacency Matrix (`DIMENSION_AGENTS`) để biên dịch Canonical IR thành Effective YAML.
- **Việt Hóa 100% Phỏng Vấn & A/B Calibration**:
  - Việt hóa hoàn toàn trích xuất DNA, câu hỏi phỏng vấn (`DIMENSION_VI`), và 2 bản văn mẫu A/B tương phản trong `analyzer.py` và `interview.py`.
- **Sửa Lỗi Khớp Tên File Biên Dịch (`AGENT_FILENAME_MAP`)**:
  - Khắc phục triệt me lỗi lệch tên file khi biên dịch bằng `AGENT_FILENAME_MAP` trong `compiler.py`, giúp các file skill biên dịch khớp 100% với tên file quy định bởi hợp đồng `flow/*.yaml` (`story_architect.yaml`, `writing_agent.yaml`, `sensory_capture.yaml`, `cosmic_signal_reader.yaml`...).
- **Quy Trình Xuất Bản An Toàn (Publish Safety Pipeline)**:
  - Tích hợp pipeline 4 bước trong `ui/app.py`: `Staging` -> `Contract Validation` -> `Backup` -> `Atomic Replace / Rollback`, giúp nút Publish an toàn tuyệt đối, loại bỏ nguy cơ làm hỏng hợp đồng phong cách.
- **Động Cơ Gemini API Direct Client (`engine/gemini_client.py`)**:
  - Thêm client kết nối trực tiếp đến Gemini API (`gemini-3.5-flash`), hỗ trợ router gán client động per-stage.
- **Thực Hiện Viết Thực Tế Qua Antigravity Bridge Local Quota (`--client antigravity`)**:
  - Chạy thành công workflow Moment mode với style `va-natural` (Vân Anh Natural) bằng Local Model Quota (`examples/moment_1.md`), tạo ra bản blog khoảnh khắc đạt tiêu chuẩn chất lượng cao.
- **Bộ Kiểm Thử Hợp Đồng & Zero-Cost Smoke Test (`tests/test_voice_lab.py`)**:
  - Thêm test suite kiểm thử 100% độ phủ ma trận kề `DIMENSION_AGENTS` và công cụ smoke test kiểm chứng độ phủ từ khóa không tốn API quota.

## Phiên bản: Hệ Thống Quản Trị & Nâng Cấp Phong Cách Viết Đa Năng (Multi-Editable-Style V5.0 Final) (2026-07-25)
> **Tham chiếu kế hoạch phê duyệt:** [docs/2026-07-25-multi-editable-style-upgrade-plan-final.md](file:///D:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/docs/2026-07-25-multi-editable-style-upgrade-plan-final.md)

- **Phân cấp Không gian tên 2 Chiều (`skills/<mode>/<slug>/`)**:
  - Di dời toàn bộ kỹ năng theo ma trận `Mode x Style`: `skills/deep/reflective/`, `skills/deep/provocative/`, và `skills/moment/reflective/`.
  - Thiết lập cơ chế bảo vệ (`is_protected: true`) trong `style_meta.yaml` cho các phong cách hệ thống.
  - Giữ nguyên `skills/editorial_learning.yaml` tại gốc `skills/` (Immutable System Exception).
- **Style Service & Backend Layer (`engine/style_manager.py`)**:
  - Triển khai trọn vẹn 6 API CRUD (`list_styles`, `get_style_detail`, `save_style_file`, `create_style`, `rename_style`, `delete_style`).
  - Tích hợp Trình kiểm duyệt YAML theo Nhóm 2 Tầng (2-Tier Group-Based Validator), phân loại Hard Check theo nhóm A/B/Moment để tránh báo lỗi sai và Soft Warning cảnh báo thiếu guardrails.
  - Đảm bảo an toàn I/O tuyệt đối: Slug Allowlist Regex, Atomic Write (`.tmp` + `os.replace`), và cơ chế Rollback (`shutil.rmtree`) khi lỗi nhân bản.
  - Tích hợp hệ thống Quản lý Bí danh (`previous_slugs`) tự động giải quyết ánh xạ slug khi đổi tên style cho cả workflow lẫn learning loop.
- **Strict Discovery & Fail-Fast Routing (`engine/workflow.py` & `run_workflow.py`)**:
  - Loại bỏ hoàn toàn cơ chế "silent fallback" âm thầm chuyển về style `reflective`.
  - Quét hợp đồng Flow YAML (`flow/*.yaml`) để xác minh folder style buộc phải chứa đủ 100% file skill, báo lỗi Fail-Fast ngay lập tức nếu vi phạm.
- **Streamlit Local UI Experience (`ui/app.py` & `ui/styles.css`)**:
  - Xây dựng giao diện Dark Theme cao cấp (Slate Gray, Warm Gold, Electric Cyan) với 4 Tab chuyên biệt.
  - **Style Gallery**: Khám phá danh sách Card UI, khóa nút xóa với System Style, tích hợp Modal Đổi tên Style.
  - **Style Studio**: Hỗ trợ Manual Clone style V1 mượt mà.
  - **YAML Code Editor**: Tích hợp `streamlit-code-editor` kèm tự động fallback sang `st.text_area` monospace, Live Validator Alert hiển thị lỗi/warning khi lưu.
  - **Live Workbench**: Chạy kiểm chứng hợp đồng Flow và định tuyến mô phỏng trong 1-2 giây không tốn API quota.
- **Kiểm Thử Hồi Quy Toàn Diện**:
  - Cập nhật test suites `test_workflow_contract.py` và `test_moment_blog_mode.py` cho cấu trúc namespace mới.
  - Xây dựng bộ unit test mới `tests/test_style_manager.py` kiểm thử 100% CRUD API, Validator, Alias Wiring và Rollback.

## Phiên bản: Hệ Hai Writing Modes (Dual Writing Modes System) (2026-07-22)
> **Tham chiếu kế hoạch phê duyệt:** [docs/2026-07-22-mindful_writing_os-two-writing-modes-final.md](file:///D:/Nghi%C3%AAn%20c%E1%BB%A9u%20AI/write_blog/docs/2026-07-22-mindful_writing_os-two-writing-modes-final.md)

- **Hệ Thống Hai Chế Độ Viết (`deep_blog_mode` & `moment_blog_mode`)**:
  - Tách biệt hai quy trình: bài viết dài phản tư sâu (1000-1500 từ) và bài viết ngắn khoảnh khắc (300-600 từ).
- **Tạo 6 Skill YAML Cho Moment Mode (`skills/moment/reflective/`)**:
  - `sensory_capture.yaml`: Ghi nhận cảnh vật, âm thanh, cảm giác thân thể.
  - `inner_weather.yaml`: Gọi tên thời tiết bên trong gắn với biểu hiện cơ thể.
  - `cosmic_signal_reader.yaml`: Lắng nghe tín hiệu trực giác nhỏ có căn cứ.
  - `moment_writer.yaml`: Viết nháp ngắn (300-600 từ) giữ năng lượng hiện tại.
  - `breath_editor.yaml`: Cắt gọt nhẹ nhàng, làm bài thở ra.
  - `gentle_witness.yaml`: Ghi nhận điềm tĩnh độ tươi mới của bài viết.
- **Tạo & Tối Ưu Flow YAML (`flow/`)**:
  - Thêm `flow/write_moment_blog.yaml` định nghĩa quy trình 6 bước cho Moment Blog.
  - Thêm `mode: deep` vào `flow/write_blog.yaml` và loại bỏ file flow trùng lặp (`flow/write_deep_blog.yaml`).
- **Nâng Cấp Engine & CLI (`engine/`)**:
  - `run_workflow.py`: Bổ sung tham số `--mode deep|moment` (mặc định `deep`), kiểm tra cờ `--mode` linh hoạt, tự động fallback `moment+provocative -> reflective`.
  - `workflow.py`: Định tuyến flow động (`resolve_workflow_file`), nạp skill theo mode/style (`resolve_step_skill_path`), đơn giản hóa `derive_artifact_file_contents`.
  - `learning.py`: Tách biệt báo cáo learning theo mode (`learning/<mode>/<timestamp>/`), đặt tên file kết quả dạng `deep_blog_patterns.md` và `moment_blog_patterns.md`.
  - `config.example.yaml`: Thêm cấu hình token/temperature riêng cho 6 agent của Moment Mode.
- **Kiểm Thử & Documentation**:
  - Thêm `examples/moment_blog_input_template.md` làm mẫu đầu vào cho Moment mode.
  - Thêm `tests/test_moment_blog_mode.py` với 8 test cases phủ hợp đồng flow, resolution, dry-run, offline learning, và kiểm thử chung 1 input cho cả 2 mode.
  - Cập nhật `README.md` với đầy đủ tài liệu hướng dẫn hai chế độ viết.

## Phiên bản: Đa Phong Cách Multi-Style Architecture (2026-07-20)
- **Tái Cấu Trúc Thư Mục Skill (`skills/`)**:
  - Tạo `skills/reflective/` lưu 7 agent YAML gốc (Style 1 mặc định).
  - Tạo `skills/provocative/` lưu 7 agent YAML với phong cách gai góc, khiêu khích (Style 2) cùng `STYLE_BRIEF.md`.
  - Giữ `skills/editorial_learning.yaml` ở root thư mục `skills/` do logic học tập độc lập với phong cách viết.
- **Dynamic Skill Path Resolution (`engine/workflow.py`)**:
  - Tự động nạp file skill theo phong cách: `Path(step["skill"]).parent / style / Path(step["skill"]).name`.
  - Ghi thông tin `"style"` vào `metadata.json` và tên thư mục chạy dạng `{timestamp}_{style}_{slug}`.
- **CLI & Validation (`engine/run_workflow.py`)**:
  - Thêm cờ `--style` với cơ chế fail-fast kiểm tra sự tồn tại của thư mục style.
  - Hỗ trợ trích xuất tự động `style` từ `metadata.json` khi chạy `--learn-from-run`.
- **Kiểm Thử Multi-Style (`tests/test_workflow_contract.py`)**:
  - Parametrize kiểm thử hợp đồng dữ liệu cho toàn bộ các phong cách (`reflective`, `provocative`).

## Phiên bản: Prompt Caching & Token Optimization (2026-07-15)
- **Tối ưu Hóa Token đầu vào (`flow/write_blog.yaml`)**:
  - Thêm cờ `needs_author_input: false` cho stage `reader_experience`. Điều này cắt bỏ khối lượng lớn bản nháp thô khỏi "độc giả mù", vừa tiết kiệm token, vừa đảm bảo tính chân thực (blind reading).
- **Cấu trúc Prompt Caching (`engine/workflow.py`)**:
  - Chia tách `build_step_prompt` thành Static Prefix (Phần tĩnh) và Dynamic Suffix (Phần động).
  - Tối ưu vị trí của `Instruction` và `Author Input` lên đầu để tận dụng Prefix Hashing trên OpenAI/Anthropic API, có khả năng tiết kiệm lên đến 90% chi phí cho các phần lặp lại.
  - Tối ưu vị trí của `Skill YAML` xuống phần kết thúc prompt, tận dụng triệt để "Recency Bias" nhằm nâng cao độ tuân thủ của LLM.

## Phiên bản: Hỗ trợ Client Routing theo Stage (2026-07-15)
- **Client Router (`engine/client_router.py`)**: Thêm module định tuyến, cho phép gán LLM Client (openai, antigravity) riêng biệt cho từng Stage.
- **Mở rộng CLI (`run_workflow.py`)**: Bổ sung tham số `--client-map` để override client cho các Stage cụ thể (VD: `--client-map "story_architect=antigravity"`), với `--client` đóng vai trò fallback.
- **Metadata Logging**: Cập nhật file `metadata.json` thêm trường `client_routing` để theo dõi việc sử dụng Router.
- **Kiểm thử**: Viết thêm `tests/test_client_router.py` để đảm bảo độ tin cậy của bộ định tuyến mới.

## Phiên bản: Tích hợp Antigravity & Hoàn thiện Refactoring (2026-07-14)
- **Dependency Injection (DI)**: Bổ sung khả năng DI `LlmClient` cho hàm `run_workflow.py` và `engine/workflow.py`, giúp cô lập toàn toàn luồng xử lý LLM.
- **Antigravity Bridge**: Thêm `engine/antigravity_bridge.py` để giao tiếp với model Antigravity cục bộ thông qua cơ chế đọc/ghi file tạm thời (`temp_llm`). Xóa bỏ logic fallback hỗn tạp cũ từ `openai_client.py`.
- **Bảo mật và Tính ổn định**: 
  - Khởi tạo timeout 300 giây cho file-bridge để chống treo hệ thống.
  - Bổ sung `provider` string (`openai` hoặc `antigravity`) vào metadata để tăng tính minh bạch.
  - Chuyển TypeAlias `LlmClient` theo đúng chuẩn PEP 8.
- **Kiểm thử**: Viết thêm `tests/test_antigravity_bridge.py` với Mock Object giả lập đầy đủ luồng file I/O và Timeout.

## Phiên bản: Tái thiết kế Editorial Workflow (2026-07-14)
- **Phân định ranh giới tác vụ**: Tổ chức lại hệ thống Agent theo triết lý "Mỗi agent bảo vệ một chân lý và không trả lời thay câu hỏi của agent khác".
- **Agent mới (`editor_agent`)**: Đóng vai trò là Biên tập viên kết nối, đứng ngay sau `reader_experience`.
- **Cập nhật Skill YAML**: 
  - `writing_agent` trở thành Ghost Writer tạo bản nháp trung thành.
  - `reader_experience` trở thành Sổ tay độc giả (không phán xét hay đề xuất sửa lỗi).
  - `coach_agent` phân tích sâu các điểm mù sau khi bản nháp đã được edit.
  - `future_self` chỉ đưa ra quan sát tương lai, trả quyền quyết định bài viết cuối (`final_blog.md`) lại cho người viết.
- **Hỗ trợ Secondary Artifact**: Bổ sung cơ chế để sinh ra các file nhật ký phụ (như `edit_log.md` song song với `edited_blog.md`).

## Phiên bản: Engine Modularization (2026-07-10)
- **Tách Monolith**: Đập bỏ file script 892 dòng duy nhất thành các module con `utils.py`, `parser.py`, `openai_client.py`, `learning.py`, `workflow.py`.
- **Cơ chế Retry (Exponential Backoff)**: Thêm retry cho OpenAI Client khi gặp mã lỗi 429, 500, 503.
- **Bảo mật API Key**: Hiển thị UserWarning nếu nhúng cứng API Key thay vì dùng biến môi trường.
- **Chuẩn hóa YAML**: Sửa lại các key cấu trúc trong `future_self.yaml` cho đồng bộ với dự án (`sections`).

## Phiên bản: Handoff Layer (2026-07-10)
- **Artifact vs Handoff**: Thiết lập yêu cầu tách biệt hai luồng đầu ra cho mọi agent.
  - `Artifact`: Đầy đủ, lưu để audit và learning.
  - `Handoff`: Dạng nén gọn (120-250 từ), dùng làm input cho các bước tiếp theo.
- **Context Policy**: Chuyển mọi quyết định truyền Context vào file `write_blog.yaml`, thay vì code logic trong Python.
- **Cơ chế Fallback**: Đề phòng trường hợp AI sinh thiếu cấu trúc Handoff, hệ thống sẽ fallback an toàn thay vì crash.
- Tự động sinh `handoff_log.md` và theo dõi metrics qua `step_outputs.json` và `metadata.json`.


## [2026-07-31 16:05] Triển khai Streamlit UI và Deploy lên Render.com
- **Giao diện người dùng (UI):** Tích hợp luồng Viết Blog thành giao diện Web App với Streamlit, chia 4 bước: Nhập bài -> Kết quả -> Sửa bài -> Học hỏi. Phân chia Layout 2 cột rõ ràng.
- **Tích hợp Gemini API:** Chuyển đổi mặc định toàn bộ luồng Write Blog và Voice Lab sang sử dụng gemini-3.5-flash và sửa lỗi nạp API key từ biến môi trường.
- **Deploy:** Cấu hình thành công Web Service trên Render.com, bổ sung tính năng Auto Git Sync để giữ lại log file và cấu hình thay đổi.
- **Rebranding:** Sửa lại các thuật ngữ "Agents" thành "Trợ lý AI", đổi tên app thành "Nhà xuất bản happiLab" tạo trải nghiệm thuần Việt và thân thiện hơn.
## [2026-08-01] Supabase Persistence Migration
- Đã thay thế Git Auto Sync bằng Supabase REST API (Python `urllib`) để giải quyết triệt để lỗi auto-deploy loop trên Render.
- Thêm bảng `style_files` trên Supabase.
- Thêm logic `restore_all_styles()` khi Streamlit khởi động để tự kéo style về ổ cứng tạm của Render.
- Xóa bỏ toàn bộ mã liên quan đến `auto_git_sync` trong codebase.
