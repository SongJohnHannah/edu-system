import contextlib
import json
from pathlib import Path
import sys


def recognize(project, image):
    sys.path.insert(0, str(Path(project).resolve()))
    from server import WeChatOCR, _find_engine, _ocr_image_inner

    engine = _find_engine()
    if engine is None:
        raise RuntimeError("mediaocr engine unavailable")
    scanner = WeChatOCR(*engine)
    try:
        result = _ocr_image_inner(scanner, image)
        if result.get("errcode") != 0:
            raise RuntimeError("mediaocr recognition failed")
        return {"lines": result.get("lines", [])[:100]}
    finally:
        close = getattr(scanner, "close", None)
        if close is not None:
            close()


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        response = recognize(sys.argv[1], sys.argv[2])
    print(json.dumps(response, ensure_ascii=True))
