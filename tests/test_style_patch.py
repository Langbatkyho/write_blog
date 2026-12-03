"""Bản vá style có duyệt (ART-5.1): kiểm tra, áp tất định, zip và kênh repo.

Mọi file ghi đều nằm trong thư mục tạm của test; không gọi API, không ghi `runs/`.
"""

from __future__ import annotations

import io
import json
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import yaml

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import style_patch as sp  # noqa: E402
from engine.utils import load_yaml  # noqa: E402
from engine.voice_lab.compiler import stable_skill_hash  # noqa: E402


def change(**fields):
    base = {"file": "a.yaml", "path": [], "op": "replace", "before": None, "value": None, "reason": "r", "source": "s"}
    base.update(fields)
    return base


DATA = {
    "a.yaml": {
        "name": "a",
        "version": 3.0,
        "purpose": "Viết rõ.",
        "rules": ["Một", "Hai", "Ba"],
        "nested": {"tone": "ấm", "flag": True, "items": [{"text": "x"}]},
    }
}


class ReviewTest(unittest.TestCase):
    def codes(self, changes):
        return [r["code"] for r in sp.review_changes(DATA, changes)]

    def test_error_codes(self):
        cases = [
            (change(file="b.yaml", path=["purpose"]), "unknown_file"),
            (change(path=[]), "empty_path"),
            (change(path=["name"], before="a", value="b"), "protected_key"),
            (change(path=["version"], before="3.0", value="4"), "protected_key"),
            (change(path=["missing", "x"], before="a", value="b"), "path_not_found"),
            (change(path=["missing"], before="a", value="b"), "path_not_found"),
            (change(path=["nested", "flag"], before="True", value="b"), "not_string"),
            (change(path=["purpose"], before="Viết", value="b"), "before_mismatch"),
            (change(path=["purpose"], before="Viết rõ.", value="  "), "empty_value"),
            (change(path=["purpose"], before="Viết rõ.", value="Viết rõ."), "no_change"),
            (change(op="add", path=["rules"], value="Hai"), "duplicate"),
            (change(op="add", path=["purpose"], value="x"), "add_target_invalid"),
            (change(op="add", path=["rules", 9], value="x"), "add_target_invalid"),
            (change(op="add", path=["nested", "12"], value="x"), "add_target_invalid"),
            (change(op="remove", path=["purpose"], before="Viết rõ."), "remove_target_invalid"),
            (change(op="remove", path=["nested", "items", 0], before="x"), "remove_target_invalid"),
            (change(op="remove", path=["rules", 1], before="Một"), "before_mismatch"),
            (change(path=["rules", True], before="Hai", value="x"), "path_not_found"),
        ]
        for item, expected in cases:
            with self.subTest(expected=expected, path=item["path"]):
                self.assertEqual(self.codes([item]), [expected])

    def test_conflict_and_limit(self):
        same = [
            change(path=["rules", 1], before="Hai", value="Hai mới"),
            change(op="remove", path=["rules", 1], before="Hai"),
            change(op="add", path=["rules"], value="Bốn"),
            change(op="add", path=["rules"], value="Bốn"),
            change(op="add", path=["nested", "new"], value="x"),
            change(op="add", path=["nested", "new"], value="y"),
        ]
        self.assertEqual(self.codes(same), [None, "conflict", None, "conflict", None, "conflict"])
        many = [change(op="add", path=["rules"], value=f"R{i}") for i in range(sp.MAX_CHANGES + 2)]
        self.assertEqual(self.codes(many)[-2:], ["too_many", "too_many"])
        rejected = sp.review_changes(DATA, many)[-1]
        self.assertEqual(rejected["message"], f"Vượt quá {sp.MAX_CHANGES} thay đổi; phần dư bị loại.")

    def test_apply_uses_original_indices(self):
        changes = [
            change(op="remove", path=["rules", 0], before="Một"),
            change(path=["rules", 2], before="Ba", value="Ba mới"),
            change(op="add", path=["rules"], value="Bốn"),
            change(op="remove", path=["rules", 1], before="Hai"),
            change(op="add", path=["nested", "pace"], value="chậm"),
        ]
        patched = sp.apply_changes(DATA, changes)
        self.assertEqual(patched["a.yaml"]["rules"], ["Ba mới", "Bốn"])
        self.assertEqual(patched["a.yaml"]["nested"]["pace"], "chậm")
        self.assertEqual(DATA["a.yaml"]["rules"], ["Một", "Hai", "Ba"], "dữ liệu gốc không bị đổi")
        self.assertIsInstance(patched["a.yaml"]["version"], float)

    def test_apply_rejects_invalid(self):
        with self.assertRaises(sp.StylePatchError):
            sp.apply_changes(DATA, [change(path=["purpose"], before="sai", value="x")])


class PromptTest(unittest.TestCase):
    def test_prompt_shape(self):
        prompt = sp.build_style_patch_prompt(
            mode="deep",
            style="reflective",
            skill_yaml_by_file=[("a.yaml", "name: a\n"), ("b.yaml", "name: b\n")],
            suggestions="  Thêm {{STYLE}} vào rules.\n",
        )
        self.assertIn("style 'reflective' (mode deep)", prompt)
        self.assertIn("Chỉ sửa các file: a.yaml, b.yaml.", prompt)
        self.assertIn("Thêm {{STYLE}} vào rules.", prompt, "dữ liệu không bị thay placeholder")
        self.assertIn("### a.yaml\n```yaml\nname: a\n```\n\n### b.yaml", prompt)
        self.assertTrue(prompt.endswith("\n\nRESPONSE SCHEMA (JSON Schema)\n" + sp.proposal_schema_text()))
        self.assertNotRegex(prompt.split("RESPONSE SCHEMA")[0].replace("{{STYLE}}", ""), r"\{\{[A-Z_]+\}\}")

    def test_parse_proposal(self):
        body = json.dumps({"summary": "s", "changes": [change(path=["rules", 0], before="Một", value="1")]})
        self.assertEqual(sp.parse_proposal_text(f"```json\n{body}\n```").changes[0].path, ["rules", 0])
        for bad in ("không phải json", json.dumps({"summary": "s", "changes": [], "extra": 1})):
            with self.assertRaises(sp.StylePatchError):
                sp.parse_proposal_text(bad)


class RepoYamlTest(unittest.TestCase):
    def test_repo_yaml_round_trips_every_skill(self):
        for path in sorted((ROOT / "skills").rglob("*.yaml")):
            data = load_yaml(path)
            text = sp.dump_repo_yaml(data)
            self.assertEqual(yaml.safe_load(text), data, str(path))
            self.assertEqual(stable_skill_hash(yaml.safe_load(text)), stable_skill_hash(data))


class RepoChannelTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=ROOT)
        self.workspace = Path(self.temporary.name)
        (self.workspace / "skills" / "deep").mkdir(parents=True)
        shutil.copytree(ROOT / "skills" / "deep" / "reflective", self.workspace / "skills" / "deep" / "reflective")
        shutil.copytree(ROOT / "flow", self.workspace / "flow")
        resolver = lambda raw: Path(raw) if Path(raw).is_absolute() else self.workspace / Path(raw)  # noqa: E731
        self.patches = [
            patch("engine.style_manager.resolve_path", side_effect=resolver),
            patch("engine.style_manager.upsert_style_file", side_effect=AssertionError("không được gọi Supabase")),
        ]
        for item in self.patches:
            item.start()
        self.style_dir = self.workspace / "skills" / "deep" / "reflective"

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temporary.cleanup()

    def make_zip(self, changes, *, tamper=None):
        repo = sp.load_style_skills("deep", "reflective")
        patched = sp.apply_changes(repo, changes)
        document = sp.StylePatchDocument(
            schema_version=1,
            id="patch-1",
            mode="deep",
            style="reflective",
            created_at="2026-12-03T00:00:00Z",
            summary="Thử",
            source={"origin": "artifact", "run_id": "r1", "learning_id": "l1"},
            files=sp.patched_file_hashes(repo, patched),
            changes=changes,
        )
        if tamper:
            tamper(document, patched)
        return sp.build_patch_zip(document, patched)

    def writer_change(self):
        data = load_yaml(self.style_dir / "writing_agent.yaml")
        return [
            change(file="writing_agent.yaml", path=["supreme_rule"], before=data["supreme_rule"], value="Giữ giọng tác giả.\n"),
            change(file="coach_agent.yaml", op="add", path=["coach_note"], value="Hỏi trước khi kết luận."),
        ]

    def test_apply_protected_style_through_repo_channel(self):
        meta = load_yaml(self.style_dir / "style_meta.yaml")
        self.assertTrue(meta["is_protected"])
        before_reader = (self.style_dir / "reader_experience.yaml").read_text(encoding="utf-8")
        payload = self.make_zip(self.writer_change())

        dry = sp.apply_patch_to_repo(payload, dry_run=True)
        self.assertEqual(dry["files"], ["coach_agent.yaml", "writing_agent.yaml"])
        self.assertNotEqual(load_yaml(self.style_dir / "writing_agent.yaml")["supreme_rule"], "Giữ giọng tác giả.\n")

        result = sp.apply_patch_to_repo(payload)
        self.assertFalse(result["dry_run"])
        self.assertEqual(load_yaml(self.style_dir / "writing_agent.yaml")["supreme_rule"], "Giữ giọng tác giả.\n")
        self.assertEqual(load_yaml(self.style_dir / "coach_agent.yaml")["coach_note"], "Hỏi trước khi kết luận.")
        self.assertEqual((self.style_dir / "reader_experience.yaml").read_text(encoding="utf-8"), before_reader)
        self.assertIn("updated_at", load_yaml(self.style_dir / "style_meta.yaml"))
        self.assertEqual([p.name for p in self.style_dir.parent.iterdir() if p.name.startswith(".")], [])

        with self.assertRaisesRegex(sp.StylePatchError, "đã chứa bản vá"):
            sp.apply_patch_to_repo(payload)

    def test_rejects_stale_base_and_tampering(self):
        payload = self.make_zip(self.writer_change())
        data = load_yaml(self.style_dir / "writing_agent.yaml")
        data["purpose"] = "Đổi ngoài bản vá."
        (self.style_dir / "writing_agent.yaml").write_text(sp.dump_yaml(data), encoding="utf-8")
        with self.assertRaisesRegex(sp.StylePatchError, "đã đổi kể từ lúc tạo bản vá"):
            sp.apply_patch_to_repo(payload)

    def test_rejects_hash_and_yaml_mismatch(self):
        def bad_hash(document, patched):
            document.files["writing_agent.yaml"].patched_hash = "0" * 64

        with self.assertRaisesRegex(sp.StylePatchError, "patched_hash"):
            sp.apply_patch_to_repo(self.make_zip(self.writer_change(), tamper=bad_hash))

        def bad_yaml(document, patched):
            patched["writing_agent.yaml"] = dict(patched["writing_agent.yaml"], purpose="khác")

        with self.assertRaisesRegex(sp.StylePatchError, "YAML trong zip khác"):
            sp.apply_patch_to_repo(self.make_zip(self.writer_change(), tamper=bad_yaml))

    def test_rejects_bad_zip_entries(self):
        payload = self.make_zip(self.writer_change())
        buffer = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(payload)) as source, zipfile.ZipFile(buffer, "w") as target:
            for name in source.namelist():
                target.writestr(name, source.read(name))
            target.writestr("skills/deep/reflective/../../evil.yaml", "x: 1\n")
        with self.assertRaisesRegex(sp.StylePatchError, "đường dẫn không hợp lệ"):
            sp.apply_patch_to_repo(buffer.getvalue())
        # Mục thư mục của đúng đường dẫn bản vá (JSZip tạo ra) thì được chấp nhận.
        folders = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(payload)) as source, zipfile.ZipFile(folders, "w") as target:
            for name in ("skills/", "skills/deep/", "skills/deep/reflective/"):
                target.writestr(name, "")
            for name in source.namelist():
                target.writestr(name, source.read(name))
        self.assertTrue(sp.apply_patch_to_repo(folders.getvalue(), dry_run=True)["dry_run"])
        with self.assertRaisesRegex(sp.StylePatchError, "không phải zip"):
            sp.read_patch_zip(b"not a zip")

    def test_cli_dry_run(self):
        sys.path.insert(0, str(ROOT / "artifact"))
        import apply_style_patch

        zip_path = self.workspace / "style_patch.zip"
        zip_path.write_bytes(self.make_zip(self.writer_change()))
        self.assertEqual(apply_style_patch.main([str(zip_path), "--dry-run"]), 0)
        self.assertEqual(apply_style_patch.main([str(self.workspace / "missing.zip")]), 1)



class StreamlitControllerTest(unittest.TestCase):
    """ui/controllers/workflow_controller.py: luồng bản vá của Streamlit với Gemini giả."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=ROOT)
        self.workspace = Path(self.temporary.name)
        for mode, slug in (("deep", "reflective"), ("moment", "va-natural")):
            (self.workspace / "skills" / mode).mkdir(parents=True, exist_ok=True)
            shutil.copytree(ROOT / "skills" / mode / slug, self.workspace / "skills" / mode / slug)
        shutil.copytree(ROOT / "flow", self.workspace / "flow")
        resolver = lambda raw: Path(raw) if Path(raw).is_absolute() else self.workspace / Path(raw)  # noqa: E731
        from ui.controllers import workflow_controller as controller

        self.controller = controller
        self.prompts = []
        self.patches = [
            patch("engine.style_manager.resolve_path", side_effect=resolver),
            patch("engine.style_manager.upsert_style_file", return_value=True),
            patch.object(controller, "call_gemini", side_effect=self.fake_gemini),
        ]
        for item in self.patches:
            item.start()
        self.style_dir = self.workspace / "skills" / "moment" / "va-natural"

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temporary.cleanup()

    def fake_gemini(self, prompt, config, **kwargs):
        self.prompts.append(prompt)
        data = load_yaml(self.style_dir / "breath_editor.yaml")
        return "```json\n" + json.dumps({
            "summary": "Giữ chi tiết.",
            "changes": [
                change(file="breath_editor.yaml", path=["purpose"], before=data["purpose"], value="Giữ chi tiết đời thường.\n"),
                change(file="breath_editor.yaml", path=["output"], before="x", value="y"),
            ],
        }, ensure_ascii=False) + "\n```"

    def test_unprotected_flow_saves_only_selected(self):
        proposal = self.controller.propose_style_patch("moment", "va-natural", "- Giữ chi tiết.", {})
        self.assertFalse(proposal["is_protected"])
        self.assertIn("style 'va-natural' (mode moment)", self.prompts[0])
        self.assertEqual([r["code"] for r in proposal["review"]], [None, "protected_key"])
        picked = [proposal["changes"][0]]
        diff = self.controller.preview_style_patch("moment", "va-natural", picked)
        self.assertIn("+purpose: 'Giữ chi tiết đời thường.", diff["breath_editor.yaml"])
        self.assertIn("-purpose: ", diff["breath_editor.yaml"])
        name, payload = self.controller.build_style_patch_zip("moment", "va-natural", proposal["summary"], picked)
        document, _ = sp.read_patch_zip(payload)
        self.assertEqual((document.source.origin, name.startswith("style_patch_")), ("streamlit", True))
        before_other = (self.style_dir / "moment_writer.yaml").read_text(encoding="utf-8")
        self.assertEqual(self.controller.save_style_patch("moment", "va-natural", picked), ["breath_editor.yaml"])
        self.assertEqual(load_yaml(self.style_dir / "breath_editor.yaml")["purpose"], "Giữ chi tiết đời thường.\n")
        self.assertEqual((self.style_dir / "moment_writer.yaml").read_text(encoding="utf-8"), before_other)
        with self.assertRaises(sp.StylePatchError):
            self.controller.save_style_patch("moment", "va-natural", [proposal["changes"][1]])

    def test_protected_style_is_never_written(self):
        style_dir = self.workspace / "skills" / "deep" / "reflective"
        snapshot = {p.name: p.read_bytes() for p in style_dir.iterdir()}
        data = load_yaml(style_dir / "writing_agent.yaml")
        picked = [change(file="writing_agent.yaml", path=["supreme_rule"], before=data["supreme_rule"], value="Mới.")]
        with self.assertRaisesRegex(ValueError, "được bảo vệ"):
            self.controller.save_style_patch("deep", "reflective", picked)
        self.assertEqual({p.name: p.read_bytes() for p in style_dir.iterdir()}, snapshot)
        _, payload = self.controller.build_style_patch_zip("deep", "reflective", "s", picked)
        self.assertEqual(sp.read_patch_zip(payload)[0].style, "reflective")


if __name__ == "__main__":
    unittest.main()
