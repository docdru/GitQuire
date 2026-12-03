import base64
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import forgejo_rows as f

SAMPLE = """A: ![[report.pdf]]

B: ![[report.pdf|show]]

C: [report.pdf](docs/report.pdf "pdf")

D: [report.pdf](docs/report.pdf#page=3 "pdf show")

E: ![report.pdf](docs/report.pdf)

F: <Pdf src="docs/report.pdf" />
"""


def markdown_api(mode):
    status, body, _ = f.call(
        "POST", "/markdown",
        {"Text": SAMPLE, "Mode": mode, "Context": f"{f.BASE}/root/pdf-probe"},
        auth=f.ADMIN, headers={"Accept": "text/html"},
    )
    f.record("PDF0", None, f"POST /markdown mode={mode} -> {status}\n{body}")


def file_view():
    status, body, _ = f.call("POST", "/user/repos", {"name": "pdf-probe", "auto_init": True}, auth=f.ADMIN)
    f.record("PDF0", None, f"create root/pdf-probe -> {status}")
    content = base64.b64encode(SAMPLE.encode()).decode()
    status, body, _ = f.call(
        "POST", "/repos/root/pdf-probe/contents/page.md",
        {"content": content, "message": "probe"}, auth=f.ADMIN,
    )
    f.record("PDF0", None, f"add page.md -> {status}")
    status, page, _ = f.call(
        "GET", f"{f.BASE}/root/pdf-probe/src/branch/main/page.md",
        auth=f.ADMIN, headers={"Accept": "text/html"},
    )
    text = page if isinstance(page, str) else repr(page)
    match = re.search(r'<div class="file-view markup markdown">(.*?)</div>', text, re.S)
    f.record("PDF0", None, f"file view -> {status}\n{match.group(1) if match else text[:3000]}")


def main():
    status, body, _ = f.call("GET", "/version")
    f.record("PDF0", None, f"Forgejo {body}")
    markdown_api("gfm")
    markdown_api("file")
    file_view()


if __name__ == "__main__":
    main()
