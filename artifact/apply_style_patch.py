"""Đưa zip bản vá style (tải từ Artifact hoặc Streamlit) vào repo (ART-5.1).

Cách dùng:
    python artifact/apply_style_patch.py <style_patch_*.zip> [--dry-run] [--sync-supabase]

Script từ chối khi skill trong repo đã đổi kể từ lúc tạo bản vá, khi một thay
đổi không còn hợp lệ, hoặc khi kết quả không khớp hash. Sau khi áp: chạy test,
build lại bundle (`python artifact/build_html.py`) rồi publish lại Artifact.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.style_patch import StylePatchError, apply_patch_to_repo  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("zip_path", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="Chỉ kiểm tra, không ghi file.")
    parser.add_argument("--sync-supabase", action="store_true", help="Đồng bộ file đã ghi lên Supabase.")
    args = parser.parse_args(argv)
    try:
        result = apply_patch_to_repo(
            args.zip_path.read_bytes(), dry_run=args.dry_run, sync_remote=args.sync_supabase
        )
    except (OSError, StylePatchError) as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        return 1
    action = "Kiểm tra đạt (chưa ghi)" if result["dry_run"] else "Đã áp bản vá"
    print(f"{action}: {result['id']} -> skills/{result['mode']}/{result['style']}/ ({result['changes']} thay đổi)")
    for name in result["files"]:
        print(f"  - {name}")
    if result["warning"]:
        print(result["warning"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
