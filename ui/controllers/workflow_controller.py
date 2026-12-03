from __future__ import annotations

import datetime as dt
import difflib
import re
from pathlib import Path

from engine.workflow import (
    preview_workflow,
    preview_workflow_text,
    run_workflow,
    run_learning_loop,
)
from engine.workflow_contracts import WorkflowRunResult
from engine.gemini_client import call_gemini
from engine.style_manager import get_style_detail, save_style_files
from engine.style_patch import (
    StylePatchDocument,
    apply_changes,
    build_patch_zip,
    build_style_patch_prompt,
    dump_repo_yaml,
    dump_yaml,
    load_style_skills,
    parse_proposal_text,
    patched_file_hashes,
    review_changes,
)
from engine.utils import read_text
from engine.workflow_persistence import atomic_write_text


def preview_workbench(
    *,
    config_path: Path,
    style: str,
    mode: str,
    input_path: Path | None = None,
    input_markdown: str | None = None,
) -> WorkflowRunResult:
    if (input_path is None) == (input_markdown is None):
        raise ValueError("Phải truyền đúng một nguồn input cho workbench.")
    if input_markdown is not None:
        return preview_workflow_text(
            config_path,
            input_markdown,
            style=style,
            mode=mode,
            run_source="ui",
        )
    assert input_path is not None
    return preview_workflow(
        config_path,
        input_path,
        style=style,
        mode=mode,
        run_source="ui",
    )


def preview_metadata(preview: WorkflowRunResult) -> dict:
    return {
        "mode": preview.mode,
        "style": preview.style,
        "status": preview.status,
        "run_source": preview.run_source,
        "persisted": preview.persisted,
        "api_attempted": preview.api_attempted,
        "api_called": preview.api_called,
        "stages": {
            stage_id: {
                "status": result.status,
                "provider": result.provider,
                "model": result.model,
                "api_attempted": result.api_attempted,
                "api_called": result.api_called,
                "duration_ms": result.duration_ms,
            }
            for stage_id, result in preview.stages.items()
        },
    }


def run_real_workflow(
    *,
    config_path: Path,
    style: str,
    mode: str,
    input_text: str,
    length: str,
) -> tuple[str, str, str]:
    modified_input = f"{input_text}\n\n---\n**Ghi chú hệ thống**: Độ dài bài viết mong muốn: {length}."
    
    result = run_workflow(
        config_path=config_path,
        input_path=None,
        input_markdown=modified_input,
        dry_run=False,
        llm_client=call_gemini,
        style=style,
        mode=mode,
        persist=True,
        run_source="ui",
    )
    run_dir = result
    if not isinstance(run_dir, Path):
        raise RuntimeError(f"run_workflow trả về {type(run_dir)}, không phải Path. Kiểm tra lại cờ persist.")
    
    edited_file = "moment_edited.md" if mode == "moment" else "edited_blog.md"
    edited_content = ""
    edited_path = run_dir / edited_file
    if edited_path.exists():
        edited_content = read_text(edited_path)
    else:
        final_path = run_dir / "final_blog.md"
        if final_path.exists():
            edited_content = read_text(final_path)

    run_log = ""
    log_path = run_dir / "run_log.md"
    if log_path.exists():
        run_log = read_text(log_path)
        
    # Bỏ phần Edit Log theo yêu cầu người dùng
    # Match: "## Edit Log", "edit_log.md", "### edit_log.md", v.v.
    parts = re.split(r"(?im)^#{0,6}\s*edit[_\s]*log(?:\.md)?\s*$", edited_content)
    edited_content_stripped = parts[0].strip()
        
    return edited_content_stripped, run_log, str(run_dir)


def run_real_learning(
    *,
    config_path: Path,
    run_dir: str,
    human_edited: str,
) -> str:
    r_dir = Path(run_dir)
    atomic_write_text(r_dir / "production_blog.md", human_edited)
    
    learning_dir = run_learning_loop(
        config_path=config_path,
        run_dir=r_dir,
        dry_run=False,
        llm_client=call_gemini,
        persist=True,
        run_source="ui",
    )
    if not isinstance(learning_dir, Path):
        raise RuntimeError(f"run_learning_loop trả về {type(learning_dir)}, không phải Path. Kiểm tra lại cờ persist.")
    
    sug_path = learning_dir / "workflow_tuning_suggestions.md"
    if sug_path.exists():
        return read_text(sug_path)
    return "Không tìm thấy file gợi ý."


def _style_is_protected(mode: str, slug: str) -> bool:
    return bool(get_style_detail(mode, slug)["metadata"].get("is_protected", False))


def propose_style_patch(mode: str, slug: str, suggestions: str, config: dict) -> dict:
    """Nhờ model chuyển gợi ý tinh chỉnh thành bản vá có cấu trúc; chưa ghi gì.

    Dùng chung prompt, schema và luật kiểm tra với Claude Artifact (engine/style_patch.py).
    """
    data = load_style_skills(mode, slug)
    files = sorted(data)
    prompt = build_style_patch_prompt(
        mode=mode,
        style=slug,
        skill_yaml_by_file=[(name, dump_yaml(data[name])) for name in files],
        suggestions=suggestions,
    )
    response = call_gemini(prompt, config, max_output_tokens=8192)
    proposal = parse_proposal_text(response)
    changes = [change.model_dump() for change in proposal.changes]
    return {
        "mode": mode,
        "style": slug,
        "summary": proposal.summary,
        "changes": changes,
        "review": review_changes(data, changes),
        "is_protected": _style_is_protected(mode, slug),
    }


def preview_style_patch(mode: str, slug: str, changes: list[dict]) -> dict[str, str]:
    """Diff (unified) của từng file sau khi áp các thay đổi đã chọn."""
    data = load_style_skills(mode, slug)
    patched = apply_changes(data, changes)
    return {
        name: "".join(
            difflib.unified_diff(
                dump_yaml(data[name]).splitlines(keepends=True),
                dump_yaml(new).splitlines(keepends=True),
                fromfile=f"{name} (hiện tại)",
                tofile=f"{name} (sau khi vá)",
            )
        )
        for name, new in sorted(patched.items())
    }


def save_style_patch(mode: str, slug: str, changes: list[dict]) -> list[str]:
    """Ghi các thay đổi đã duyệt vào style (một transaction). Từ chối style được bảo vệ."""
    if _style_is_protected(mode, slug):
        raise ValueError(
            "Style hệ thống được bảo vệ: không ghi trực tiếp từ giao diện. "
            "Hãy tải bản vá (.zip) và đưa vào repo bằng artifact/apply_style_patch.py."
        )
    data = load_style_skills(mode, slug)
    patched = apply_changes(data, changes)
    texts = {name: dump_repo_yaml(new) for name, new in patched.items()}
    success, error, _ = save_style_files(mode, slug, texts)
    if not success:
        raise ValueError(f"Lỗi khi lưu bản vá: {error}")
    return sorted(texts)


def build_style_patch_zip(mode: str, slug: str, summary: str, changes: list[dict]) -> tuple[str, bytes]:
    """Zip bản vá để đưa vào repo (cùng định dạng với bản tải từ Artifact)."""
    data = load_style_skills(mode, slug)
    patched = apply_changes(data, changes)
    now = dt.datetime.now(dt.timezone.utc)
    document = StylePatchDocument(
        schema_version=1,
        id=f"{now.strftime('%Y%m%d_%H%M%S_%f')}_{mode}_{slug}",
        mode=mode,
        style=slug,
        created_at=now.isoformat().replace("+00:00", "Z"),
        summary=summary,
        source={"origin": "streamlit"},
        files=patched_file_hashes(data, patched),
        changes=changes,
    )
    return f"style_patch_{document.id}.zip", build_patch_zip(document, patched)
