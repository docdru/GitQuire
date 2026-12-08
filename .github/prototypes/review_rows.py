import base64
import json
import os
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import forgejo_rows as f
from forgejo_rows import call, git, record

OWNER = "team"
REPO = "notes"
OTHER = "elsewhere"
R = f"/repos/{OWNER}/{REPO}"
MARKER = "<!-- gq:r-a1b2c3 -->"

limited_calls = {}

PAGE_A = "\n".join(
    ["# Alpha", "", "The first paragraph stays the same.", "", "The second paragraph will be reworded.", "",
     "The third paragraph will be removed.", "", "The fourth paragraph stays.", ""]
    + [f"Filler line {i} of page alpha." for i in range(11, 51)]
) + "\n"
PAGE_A_DRAFT = PAGE_A.replace("The second paragraph will be reworded.", "The second paragraph was reworded in the draft.").replace(
    "The third paragraph will be removed.\n\n", "")
PAGE_A_DRAFT2 = PAGE_A_DRAFT.replace("The second paragraph was reworded in the draft.", "The second paragraph was reworded twice.")
PAGE_B = "# Beta\n\nBeta line three changes.\n\nBeta line five stays.\n\nBeta line seven stays.\n"
PAGE_B_DRAFT = PAGE_B.replace("Beta line three changes.", "Beta line three changed in the draft.")
PAGE_B_DRAFT2 = "A new first line pushes everything down.\n" + PAGE_B_DRAFT
PAGE_C = "# Gamma\n\nGamma text.\n"


def brief(obj, n=600):
    text = obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False)
    return text[:n].replace("\n", "\\n")


def dump(label, obj):
    print(f"::group::{label}")
    print(obj if isinstance(obj, str) else json.dumps(obj, indent=2, ensure_ascii=False))
    print("::endgroup::", flush=True)


def git_env(user, secret):
    auth = base64.b64encode(f"{user}:{secret}".encode()).decode()
    return {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.extraHeader",
            "GIT_CONFIG_VALUE_0": f"Authorization: Basic {auth}"}


def write(work, name, text):
    with open(os.path.join(work, name), "w") as fh:
        fh.write(text)


def lim(label, method, path, body=None, token=None):
    s, b, h = call(method, path, body, token=token)
    limited_calls[label] = s
    return s, b, h


def token_for(user, name, scopes, repositories=None):
    s, body = f.make_token(user, name, scopes, repositories)
    return s, (body.get("sha1") if isinstance(body, dict) else None), body


def setup():
    s, v, _ = call("GET", "/version")
    version = v.get("version", "") if isinstance(v, dict) else str(v)
    record("RV0", s == 200, f"Forgejo version {version}")
    for user in ("alice", "bob", "gitquire-bot"):
        f.make_user(user)
    call("POST", "/orgs", {"username": OWNER, "visibility": "private"}, auth=f.ADMIN)
    for repo in (REPO, OTHER):
        s, body, _ = call("POST", f"/orgs/{OWNER}/repos", {
            "name": repo, "private": True, "auto_init": True, "default_branch": "main"}, auth=f.ADMIN)
        if s not in (201, 409):
            raise RuntimeError(f"create repo {repo}: {s} {body}")
    for user in ("alice", "bob", "gitquire-bot"):
        call("PUT", f"{R}/collaborators/{user}", {"permission": "write"}, auth=f.ADMIN)
    call("PUT", f"/repos/{OWNER}/{OTHER}/collaborators/gitquire-bot", {"permission": "write"}, auth=f.ADMIN)
    return version


def swagger():
    s, spec, _ = call("GET", f.BASE + "/swagger.v1.json")
    if not isinstance(spec, dict):
        record("RV0", False, f"swagger -> {s}")
        return {}
    paths = spec.get("paths", {})
    review_paths = sorted(p for p in paths if "/pulls/" in p and ("review" in p or "comment" in p))
    lines = [f"{','.join(sorted(m.upper() for m in paths[p] if m != 'parameters'))} {p}" for p in review_paths]
    record("RV0", None, "pull request review endpoints in the API description: " + "; ".join(lines))
    odd = sorted(p for p in paths if re.search(r"resolv|suggest|conversation|thread", p, re.I))
    record("RV0", None, f"paths mentioning resolve/suggest/conversation/thread: {odd or 'none'}")
    defs = spec.get("definitions", {})
    for name in ("CreatePullReviewOptions", "CreatePullReviewComment", "PullReviewComment", "PullReview",
                 "SubmitPullReviewOptions", "EditIssueCommentOption"):
        props = sorted(defs.get(name, {}).get("properties", {}).keys())
        record("RV0", None, f"{name} fields: {props}")
    return paths


def prepare(tmp, bot_limited):
    work = os.path.join(tmp, "work")
    alice_env = git_env("alice", f.PASSWORD)
    p = git(["clone", "-q", f"{f.BASE}/{OWNER}/{REPO}.git", work], tmp, alice_env)
    if p.returncode != 0:
        raise RuntimeError(f"clone: {p.stderr}")
    git(["config", "user.name", "Alice"], work)
    git(["config", "user.email", f"alice@{f.NO_REPLY}"], work)
    write(work, "a.md", PAGE_A)
    write(work, "b.md", PAGE_B)
    write(work, "c.md", PAGE_C)
    git(["add", "."], work)
    git(["commit", "-qm", "Pages"], work)
    p = git(["push", "-q", "origin", "HEAD:main"], work, alice_env)
    if p.returncode != 0:
        raise RuntimeError(f"push main: {p.stderr}")
    bot_env = git_env("gitquire-bot", bot_limited)
    git(["checkout", "-q", "-b", "draft/review-check"], work)
    write(work, "a.md", PAGE_A_DRAFT)
    write(work, "b.md", PAGE_B_DRAFT)
    write(work, "new.md", "# New page\n\nAdded in the draft.\n")
    git(["add", "."], work)
    git(["commit", "-qm", "Draft edits"], work)
    p = git(["push", "-q", "origin", "HEAD:refs/heads/draft/review-check"], work, bot_env)
    record("RV11", p.returncode == 0, f"limited token: push the draft branch -> exit {p.returncode} {p.stderr.strip()[-160:]}")
    git(["checkout", "-q", "-b", "draft/alice", "origin/main"], work)
    write(work, "c.md", PAGE_C.replace("Gamma text.", "Gamma text, edited by Alice."))
    git(["commit", "-qam", "Alice edits c"], work)
    git(["push", "-q", "origin", "HEAD:refs/heads/draft/alice"], work, alice_env)
    git(["checkout", "-q", "draft/review-check"], work)
    return work, bot_env


def head_of(number, token):
    s, pr, _ = call("GET", f"{R}/pulls/{number}", token=token)
    return pr.get("head", {}).get("sha") if isinstance(pr, dict) else None


def review(token, number, event, body="", comments=None, label=None):
    payload = {"event": event, "body": body}
    if comments is not None:
        payload["comments"] = comments
    if label:
        return lim(label, "POST", f"{R}/pulls/{number}/reviews", payload, token=token)
    return call("POST", f"{R}/pulls/{number}/reviews", payload, token=token)


def comments_of(token, number, review_id):
    s, body, _ = call("GET", f"{R}/pulls/{number}/reviews/{review_id}/comments", token=token)
    return body if isinstance(body, list) else []


def all_comments(token, number):
    s, reviews, _ = call("GET", f"{R}/pulls/{number}/reviews", token=token)
    out = []
    for rv in reviews if isinstance(reviews, list) else []:
        for c in comments_of(token, number, rv["id"]):
            out.append(c)
    return out


def find(token, number, needle):
    return next((c for c in all_comments(token, number) if needle in (c.get("body") or "")), None)


def where(c):
    if not c:
        return "not found"
    keys = ("id", "path", "position", "original_position", "line", "commit_id", "original_commit_id",
            "pull_request_review_id", "resolver", "html_url")
    shown = {k: c.get(k) for k in keys if k in c}
    shown["user"] = (c.get("user") or {}).get("login")
    if isinstance(shown.get("resolver"), dict):
        shown["resolver"] = shown["resolver"].get("login")
    return json.dumps(shown)


def line_comment(token, number, label, path, body, new=0, old=0, extra=None):
    comment = {"path": path, "body": body, "new_position": new, "old_position": old}
    if extra:
        comment.update(extra)
    s, rv, _ = review(token, number, "COMMENT", "", [comment], label=label)
    rid = rv.get("id") if isinstance(rv, dict) else None
    got = comments_of(token, number, rid) if rid else []
    return s, rv, (got[0] if got else None)


def csrf_of(page):
    for pattern in (r'name="_csrf" content="([^"]+)"', r'name="_csrf" value="([^"]+)"', r"csrfToken: '([^']+)'"):
        m = re.search(pattern, page)
        if m:
            return m.group(1)
    return ""


def files_page(op, number):
    s, page, _ = f.get_html(op, f"{f.BASE}/{OWNER}/{REPO}/pulls/{number}/files")
    return s, page


def conversations(page, needles):
    parts = page.split("conversation-holder")[1:]
    groups = []
    for part in parts:
        head = part[:300]
        attrs = dict(re.findall(r'data-([a-z-]+)="([^"]*)"', head))
        hits = [n for n in needles if n in part[:20000]]
        groups.append({"attrs": attrs, "contains": hits})
    return groups


def web_post(op, path, form, csrf):
    form = {**form, "_csrf": csrf}
    req = urllib.request.Request(f"{f.BASE}{path}", data=urllib.parse.urlencode(form, doseq=True).encode(), method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded", "X-Csrf-Token": csrf,
                                          "Accept": "application/json, text/html"})
    try:
        with op.open(req, timeout=30) as resp:
            return resp.status, resp.read().decode(errors="replace")
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode(errors="replace")


def merge(number, token, tries=15):
    seen = []
    for _ in range(tries):
        s, body, _ = call("POST", f"{R}/pulls/{number}/merge", {"Do": "merge", "delete_branch_after_merge": False}, token=token)
        seen.append(s)
        if s != 405 or "try again later" not in str(body).lower():
            return s, body, seen
        time.sleep(1)
    return s, body, seen


def main():
    version = setup()
    paths = swagger()
    s, bot_limited, body = token_for("gitquire-bot", "wiki-limited", ["write:repository"], [{"owner": OWNER, "name": REPO}])
    record("RV11", s == 201 and bool(bot_limited), f"bot token limited to {OWNER}/{REPO} with write:repository only -> {s}")
    if not bot_limited:
        raise RuntimeError(f"limited token: {body}")
    s, bot_full, _ = token_for("gitquire-bot", "full", ["write:repository", "write:issue", "read:user"])
    s2, bot_issue_limited, b2 = token_for("gitquire-bot", "wiki-limited-issue", ["write:repository", "write:issue"],
                                          [{"owner": OWNER, "name": REPO}])
    record("RV11", None, f"a repository-limited token with write:repository + write:issue can be made -> {s2} {'' if bot_issue_limited else brief(b2, 200)}")
    _, bob, _ = token_for("bob", "bob", ["write:repository", "write:issue", "read:user"])
    _, alice, _ = token_for("alice", "alice", ["write:repository", "write:issue", "read:user"])

    tmp = tempfile.mkdtemp()
    try:
        work, bot_env = prepare(tmp, bot_limited)
        s, pr, _ = lim("open pull request", "POST", f"{R}/pulls", {"head": "draft/review-check", "base": "main", "title": "Draft review check"}, token=bot_limited)
        if s != 201:
            raise RuntimeError(f"open PR: {s} {pr}")
        n = pr["number"]
        head1 = pr["head"]["sha"]
        record("RV11", True, f"limited token: open pull request #{n} -> {s}")
        s, pr2, _ = call("POST", f"{R}/pulls", {"head": "draft/alice", "base": "main", "title": "Alice draft"}, token=alice)
        n2 = pr2.get("number") if isinstance(pr2, dict) else None
        s, files, _ = lim("list changed files", "GET", f"{R}/pulls/{n}/files", token=bot_limited)
        record("RV0", s == 200, f"changed files of #{n} -> {s} {[(x.get('filename'), x.get('status')) for x in files] if isinstance(files, list) else brief(files)}")

        rv1_text = "**@alice** (via GitQuire): Is this wording final?"
        s, rv, c1 = line_comment(bot_limited, n, "review COMMENT with a line comment", "a.md", f"{rv1_text}\n\n{MARKER}", new=5)
        record("RV1", s == 200 and c1 is not None, f"COMMENT review with a comment on a.md new line 5 (changed) -> {s}; review state {rv.get('state') if isinstance(rv, dict) else brief(rv)}")
        record("RV1", None, f"read back: {where(c1)}")
        if c1:
            dump("RV1 one review comment as the API returns it", c1)
        if isinstance(rv, dict):
            dump("RV1 the review as the API returns it", rv)

        s, rv, c2 = line_comment(bot_limited, n, "line comment on a removed line", "a.md", "On the removed paragraph.", old=7)
        record("RV2", s == 200 and c2 is not None, f"comment on a.md OLD line 7 (removed) with old_position=7, new_position=0 -> {s} {'' if s == 200 else brief(rv, 200)}")
        record("RV2", None, f"read back: {where(c2)}")

        s, rv, c3 = line_comment(bot_limited, n, "line comment on a context line", "a.md", "On an unchanged context line.", new=3)
        record("RV3", None, f"comment on a.md new line 3 (unchanged, inside the hunk) -> {s}; read back {where(c3)}")
        s, rv, c4 = line_comment(bot_limited, n, "line comment outside the diff", "a.md", "On a line far outside the diff.", new=30)
        record("RV3", None, f"comment on a.md new line 30 (outside every hunk) -> {s} {'' if s == 200 else brief(rv, 200)}; read back {where(c4)}")
        s, rv, c5 = line_comment(bot_limited, n, "line comment with range fields", "a.md", "Range attempt 3 to 5.", new=5,
                                 extra={"start_line": 3, "line": 5, "start_side": "RIGHT", "side": "RIGHT"})
        record("RV3", None, f"comment with GitHub-style range fields start_line=3,line=5 added -> {s}; read back {where(c5)} (range kept: {bool(c5 and ('start_line' in c5))})")
        s, rv, c6 = line_comment(bot_limited, n, "line comment with both positions", "a.md", "Both positions given.", new=5, old=5)
        record("RV3", None, f"comment with new_position=5 and old_position=5 -> {s}; read back {where(c6)}")
        s, rv, c7 = line_comment(bot_limited, n, "line comment on an unchanged file", "c.md", "On a file the PR does not change.", new=3)
        record("RV3", None, f"comment on c.md (not in the PR) -> {s} {'' if s == 200 else brief(rv, 200)}; read back {where(c7)}")
        s, rv, cb = line_comment(bot_limited, n, "line comment on b.md", "b.md", "On beta line five.", new=5)
        record("RV3", None, f"comment on b.md new line 5 (context) -> {s}; read back {where(cb)}")
        s, rv, cn = line_comment(bot_limited, n, "line comment on an added file", "new.md", "On the new page.", new=3)
        record("RV3", None, f"comment on new.md line 3 (added file) -> {s}; read back {where(cn)}")
        s, rv, _ = review(bot_limited, n, "COMMENT", "", [])
        record("RV3", None, f"COMMENT review with no body and no comments -> {s} {brief(rv, 200)}")
        s, rv, _ = review(bot_limited, n, "COMMENT", "", [{"path": "a.md", "body": "", "new_position": 5}])
        record("RV3", None, f"line comment with an empty body -> {s} {brief(rv, 200)}")

        for event in ("COMMENT", "REQUEST_CHANGES", "APPROVED"):
            s, rv, _ = review(bot_limited, n, event, f"**@bob** (via GitQuire): verdict {event}", label=f"review {event} on own PR")
            record("RV4", None, f"bot on the PR it opened itself: {event} -> {s} state {rv.get('state') if isinstance(rv, dict) else ''} {'' if s == 200 else brief(rv, 200)}")
        if n2:
            for event in ("COMMENT", "REQUEST_CHANGES"):
                s, rv, _ = review(bot_limited, n2, event, f"**@bob** (via GitQuire): verdict {event}", label=f"review {event} on alice's PR")
                record("RV4", None, f"bot on alice's PR #{n2}: {event} -> {s} state {rv.get('state') if isinstance(rv, dict) else brief(rv, 200)} official {rv.get('official') if isinstance(rv, dict) else ''}")
        s, reviews, _ = lim("list reviews", "GET", f"{R}/pulls/{n}/reviews", token=bot_limited)
        summary = [{k: r.get(k) for k in ("id", "state", "official", "stale", "dismissed", "comments_count", "commit_id")} | {"user": (r.get("user") or {}).get("login")}
                   for r in reviews] if isinstance(reviews, list) else reviews
        record("RV5", s == 200, f"GET reviews -> {s}: {brief(summary, 1500)}")
        if isinstance(reviews, list) and reviews:
            s, one, _ = lim("get one review", "GET", f"{R}/pulls/{n}/reviews/{reviews[0]['id']}", token=bot_limited)
            record("RV5", s == 200, f"GET reviews/{{id}} -> {s}, fields {sorted(one.keys()) if isinstance(one, dict) else brief(one)}")
            s, cs, _ = lim("get review comments", "GET", f"{R}/pulls/{n}/reviews/{reviews[0]['id']}/comments", token=bot_limited)
            record("RV5", s == 200, f"GET reviews/{{id}}/comments -> {s}, comment fields {sorted(cs[0].keys()) if isinstance(cs, list) and cs else cs}")
        s, ic, _ = lim("issue comments of the PR", "GET", f"{R}/issues/{n}/comments", token=bot_limited)
        s_full, ic_full, _ = call("GET", f"{R}/issues/{n}/comments", token=bot_full)
        record("RV5", None, f"GET issues/{{n}}/comments: limited token -> {s}; full token -> {s_full}, {len(ic_full) if isinstance(ic_full, list) else brief(ic_full)} entries, includes line comments: {any(MARKER in (x.get('body') or '') for x in ic_full) if isinstance(ic_full, list) else False}")
        s, tl, _ = call("GET", f"{R}/issues/{n}/timeline", token=bot_full)
        kinds = sorted({x.get("type") for x in tl}) if isinstance(tl, list) else brief(tl)
        record("RV5", None, f"GET issues/{{n}}/timeline -> {s}, entry types {kinds}")
        s, tl, _ = lim("timeline", "GET", f"{R}/issues/{n}/timeline", token=bot_limited)

        bob_text = "Bob replies on the same line through the API."
        reply_paths = [p for p in paths if p.endswith("/reviews/{id}/comments")]
        methods = sorted(paths.get(reply_paths[0], {}).keys()) if reply_paths else []
        record("RV6", None, f"reviews/{{id}}/comments methods in the API description: {methods}")
        rid1 = c1.get("pull_request_review_id") if c1 else None
        api_reply = "Bot reply through reviews/{id}/comments."
        if rid1:
            s, b, _ = lim("POST into an existing review", "POST", f"{R}/pulls/{n}/reviews/{rid1}/comments",
                          {"body": api_reply, "path": "a.md", "new_position": 5}, token=bot_limited)
            record("RV6", s == 200, f"POST reviews/{rid1}/comments (add a comment to an existing review, same path and line) -> {s}; read back {where(find(bot_limited, n, api_reply))}")
            s, b, _ = call("POST", f"{R}/pulls/{n}/reviews/{rid1}/comments", {"body": "Reply without path or line."}, token=bot_limited)
            record("RV6", None, f"POST reviews/{rid1}/comments with only a body (no path, no line) -> {s}; read back {where(find(bot_limited, n, 'Reply without path or line.'))}")
        s, rv, cr = line_comment(bob, n, None, "a.md", bob_text, new=5)
        record("RV6", s == 200, f"bob: a new COMMENT review on the same path/line (a.md new 5) -> {s}; read back {where(cr)}")
        bot_on_bob = "Bot reply inside the review of bob."
        if cr:
            s, b, _ = lim("POST into another person's review", "POST", f"{R}/pulls/{n}/reviews/{cr['pull_request_review_id']}/comments",
                          {"body": bot_on_bob, "path": "a.md", "new_position": 5}, token=bot_limited)
            got = find(bot_limited, n, bot_on_bob)
            record("RV6", None, f"bot adds a comment to bob's review {cr['pull_request_review_id']} (reply in a thread a person started) -> {s} {'' if s == 200 else brief(b, 200)}; read back {where(got)}")
        op = f.web_login("bob")
        s, page = files_page(op, n)
        groups = conversations(page, [rv1_text, api_reply, bob_text, bot_on_bob, "On the removed paragraph.", "On beta line five."])
        record("RV6", None, f"files page -> {s}; conversations as the web shows them: {brief(groups, 2500)}")
        joined = any(rv1_text in g["contains"] and bob_text in g["contains"] for g in groups)
        record("RV6", None, f"the new review comment on the same line joins the first conversation in the web view: {joined}")
        csrf = csrf_of(page)
        web_reply = "Bob replies through the web form."
        if rid1:
            s, out = web_post(op, f"/{OWNER}/{REPO}/pulls/{n}/files/reviews/comments", {
                "origin": "diff", "content": web_reply, "side": "proposed", "line": "5", "path": "a.md",
                "reply": str(rid1), "single_review": "true", "latest_commit_id": head1}, csrf)
            cw = find(bot_limited, n, web_reply)
            record("RV6", None, f"for comparison, the web reply form (a session, not the API) -> {s}; lands in review {cw.get('pull_request_review_id') if cw else None} (first review {rid1}); {where(cw)}")

        resolve_paths = [p for p in paths if re.search(r"resolv", p, re.I)]
        record("RV7", None, f"resolve endpoints in the API description: {resolve_paths or 'none'}")
        if c1 and rid1:
            s, b, _ = call("POST", f"{R}/pulls/{n}/reviews/{rid1}/comments/{c1['id']}/resolve", {}, token=bot_full)
            record("RV7", None, f"guess POST reviews/{{id}}/comments/{{cid}}/resolve -> {s}")
            req_headers = {"Authorization": "token " + bot_full}
            s, b, _ = call("POST", f"{f.BASE}/{OWNER}/{REPO}/issues/resolve_conversation", form={
                "origin": "diff", "action": "Resolve", "comment_id": str(c1["id"])}, headers=req_headers)
            record("RV7", None, f"web route /issues/resolve_conversation with the bot's token instead of a session -> {s} {brief(b, 160)}")
            s, page = files_page(op, n)
            csrf = csrf_of(page) or csrf
            s, out = web_post(op, f"/{OWNER}/{REPO}/issues/resolve_conversation", {
                "origin": "diff", "action": "Resolve", "comment_id": str(c1["id"])}, csrf)
            after = find(bot_limited, n, rv1_text)
            other = find(bot_limited, n, bob_text)
            record("RV7", None, f"bob resolves through the web route with a session -> {s}; API then shows first comment {where(after)}; bob's comment on the same line {where(other)}")
            s, out = web_post(op, f"/{OWNER}/{REPO}/issues/resolve_conversation", {
                "origin": "diff", "action": "UnResolve", "comment_id": str(c1["id"])}, csrf)
            after = find(bot_limited, n, rv1_text)
            record("RV7", None, f"bob unresolves -> {s}; API then shows resolver {where(after)}")

        if c3:
            cid = c3["id"]
            s, b, _ = lim("GET a review comment as an issue comment", "GET", f"{R}/issues/comments/{cid}", token=bot_limited)
            s_full, b_full, _ = call("GET", f"{R}/issues/comments/{cid}", token=bot_full)
            record("RV8", None, f"GET issues/comments/{cid} (a review comment): limited token -> {s}; full token -> {s_full} {brief(b_full, 200)}")
            s, b, _ = lim("PATCH a review comment", "PATCH", f"{R}/issues/comments/{cid}", {"body": "Edited by the limited token."}, token=bot_limited)
            record("RV8", None, f"edit own review comment via PATCH issues/comments/{{id}} with the limited token -> {s} {brief(b, 160)}")
            s, b, _ = call("PATCH", f"{R}/issues/comments/{cid}", {"body": f"Edited with write:issue.\n\n{MARKER}"}, token=bot_full)
            back = find(bot_limited, n, "Edited with write:issue.")
            record("RV8", s in (200, 201), f"edit own review comment with a token that has write:issue -> {s}; read back through the review: {where(back)}, updated_at {back.get('updated_at') if back else None} vs created_at {back.get('created_at') if back else None}")
            if bot_issue_limited:
                s, b, _ = call("PATCH", f"{R}/issues/comments/{cid}", {"body": "Edited with a limited write:issue token."}, token=bot_issue_limited)
                record("RV8", None, f"edit with the repository-limited write:repository+write:issue token -> {s}")
            if cr:
                s, b, _ = call("PATCH", f"{R}/issues/comments/{cr['id']}", {"body": "The bot edits bob's comment."}, token=bot_full)
                record("RV8", None, f"bot (writer) edits bob's review comment -> {s} {brief(b, 120)}")
        if c4 or c6:
            target = c6 or c4
            del_paths = [p for p in paths if p.endswith("/reviews/{id}/comments/{comment}")]
            record("RV8", None, f"review comment item path in the API description: {[(p, sorted(paths[p].keys())) for p in del_paths]}")
            s, b, _ = lim("DELETE a review comment via pulls", "DELETE", f"{R}/pulls/{n}/reviews/{target['pull_request_review_id']}/comments/{target['id']}", token=bot_limited)
            record("RV8", None, f"DELETE pulls/{{n}}/reviews/{{id}}/comments/{{cid}} with the limited token -> {s} {brief(b, 160)}")
            if s not in (200, 204):
                s, b, _ = lim("DELETE a review comment via issues", "DELETE", f"{R}/issues/comments/{target['id']}", token=bot_limited)
                record("RV8", None, f"DELETE issues/comments/{{id}} with the limited token -> {s} {brief(b, 160)}")
                s, b, _ = call("DELETE", f"{R}/issues/comments/{target['id']}", token=bot_full)
                record("RV8", None, f"DELETE issues/comments/{{id}} with write:issue -> {s} {brief(b, 160)}")
            gone = find(bot_limited, n, target["body"]) is None
            record("RV8", None, f"deleted comment gone from the review's comments: {gone}")
        s, rv, cbob = line_comment(bob, n, None, "b.md", "Bob's comment the bot tries to delete.", new=7)
        if cbob:
            s, b, _ = lim("DELETE another person's review comment", "DELETE", f"{R}/pulls/{n}/reviews/{cbob['pull_request_review_id']}/comments/{cbob['id']}", token=bot_limited)
            record("RV8", None, f"bot (writer) deletes bob's review comment with the limited token -> {s} {brief(b, 160)}")
        s, rv, _ = review(bot_limited, n, "COMMENT", "", [{"path": "b.md", "body": "A review to delete.", "new_position": 7}])
        if isinstance(rv, dict) and rv.get("id"):
            s, b, _ = lim("DELETE a whole review", "DELETE", f"{R}/pulls/{n}/reviews/{rv['id']}", token=bot_limited)
            record("RV8", None, f"DELETE a whole COMMENT review (with one line comment) with the limited token -> {s} {brief(b, 160)}")

        suggestion = "**@bob** (via GitQuire): Suggested change\n\n```suggestion\nThe second paragraph, as the reviewer suggests.\n```\n\n<!-- gq:r-d4e5f6 -->"
        s, rv, cs = line_comment(bot_limited, n, "line comment with a suggestion block", "a.md", suggestion, new=5)
        record("RV9", s == 200 and cs is not None and cs.get("body") == suggestion, f"comment with a ```suggestion block -> {s}; body stored byte for byte: {bool(cs and cs.get('body') == suggestion)}")
        apply_paths = [p for p in paths if re.search(r"suggest|apply", p, re.I)]
        record("RV9", None, f"API paths for applying suggestions: {apply_paths or 'none'}")
        s, html_out, _ = call("POST", "/markdown", {"Text": suggestion, "Mode": "gfm", "Context": f"{OWNER}/{REPO}"}, token=bot_full)
        record("RV9", None, f"POST /markdown of the body -> {s}: {brief(html_out, 500)}")
        record("RV13", None, f"echo markers kept byte for byte in the API body: first comment {bool(c1 and MARKER in c1.get('body', ''))}, suggestion comment {bool(cs and 'gq:r-d4e5f6' in cs.get('body', ''))}; visible in rendered HTML: {'gq:r-' in str(html_out)}")
        s, page = files_page(op, n)
        idx = page.find("The second paragraph, as the reviewer suggests.")
        record("RV9", None, f"files page: suggestion text at {idx}; 'suggestion' occurs {page.count('suggestion')} times; snippet {brief(page[max(0, idx - 400): idx + 200], 600) if idx >= 0 else ''}")

        p = git(["fetch", "-q", "origin"], work, bot_env)
        write(work, "a.md", PAGE_A_DRAFT2)
        write(work, "b.md", PAGE_B_DRAFT2)
        git(["commit", "-qam", "Second draft edits"], work)
        p = git(["push", "-q", "origin", "HEAD:refs/heads/draft/review-check"], work, bot_env)
        head2 = git(["rev-parse", "HEAD"], work).stdout.strip()
        for _ in range(30):
            if head_of(n, bot_limited) == head2:
                break
            time.sleep(1)
        time.sleep(5)
        record("RV10", head_of(n, bot_limited) == head2, f"pushed a commit that rewords a.md line 5 again and inserts a line at the top of b.md -> exit {p.returncode}; PR head {head2[:10]} (first head {head1[:10]})")
        for label, needle in (("a.md line 5, line changed", rv1_text), ("b.md line 5, line moved to 6", "On beta line five."),
                              ("a.md old line 7", "On the removed paragraph."), ("a.md line 30, untouched", "On a line far outside the diff.")):
            record("RV10", None, f"after the push, {label}: {where(find(bot_limited, n, needle))}")
        s, reviews, _ = call("GET", f"{R}/pulls/{n}/reviews", token=bot_limited)
        stale = [(r.get("id"), r.get("state"), r.get("stale"), (r.get("commit_id") or "")[:10]) for r in reviews] if isinstance(reviews, list) else reviews
        record("RV10", None, f"reviews after the push (id, state, stale, commit): {stale}")
        s, page = files_page(op, n)
        groups = conversations(page, [rv1_text, "On beta line five.", "On the removed paragraph.", "On a line far outside the diff."])
        record("RV10", None, f"files page after the push: 'outdated' occurs {page.lower().count('outdated')} times; conversations {brief(groups, 2000)}")
        for query in ("?show-outdated=true", "?show_outdated=true"):
            s, page = f.get_html(op, f"{f.BASE}/{OWNER}/{REPO}/pulls/{n}/files{query}")[:2]
            groups = conversations(page, [rv1_text, "On beta line five.", "On a line far outside the diff."])
            record("RV10", None, f"files page{query} -> {s}: {len(groups)} conversations {brief(groups, 1200)}")
        s, conv, _ = f.get_html(op, f"{f.BASE}/{OWNER}/{REPO}/pulls/{n}")
        i = conv.find("Is this wording final?")
        near = conv[max(0, i - 3000): i] if i >= 0 else ""
        record("RV10", None, f"conversation tab: first comment shown: {i >= 0}; 'outdated' within the 3000 characters before it: {'outdated' in near.lower()}; 'outdated' occurs {conv.lower().count('outdated')} times on the tab")
        s, rv, c_new = line_comment(bot_limited, n, "line comment after a new push", "a.md", "On the twice reworded line.", new=5)
        record("RV10", None, f"a new comment on a.md line 5 after the push -> {s}; read back {where(c_new)}")

        s, b, _ = lim("issue comment on the PR (verdict as a comment)", "POST", f"{R}/issues/{n}/comments", {"body": "**@bob** (via GitQuire) approved."}, token=bot_limited)
        record("RV11", None, f"limited token: issue comment on the PR (a verdict as a comment) -> {s} {brief(b, 160)}")
        s, b, _ = call("POST", f"{R}/issues/{n}/comments", {"body": "**@bob** (via GitQuire) approved."}, token=bot_full)
        record("RV11", None, f"token with write:issue: the same issue comment -> {s}")
        if bot_issue_limited:
            s, b, _ = call("POST", f"{R}/issues/{n}/comments", {"body": "Limited write:issue token."}, token=bot_issue_limited)
            record("RV11", None, f"repository-limited write:repository+write:issue token: the same issue comment -> {s}")
        s, b, _ = call("GET", f"/repos/{OWNER}/{OTHER}/pulls", token=bot_limited)
        record("RV11", s in (403, 404), f"limited token on the other repository -> {s}")
        record("RV11", None, "limited token (write:repository, one repository), every call: " + "; ".join(f"{k} -> {v}" for k, v in limited_calls.items()))

        if n2:
            s, b, _ = call("POST", f"{R}/branch_protections", {"rule_name": "main", "branch_name": "main", "required_approvals": 1,
                                                                "enable_approvals_whitelist": False, "enable_push": True}, auth=f.ADMIN)
            record("RV12", s == 201, f"branch protection on main, 1 approval needed, no allow-list -> {s} {'' if s == 201 else brief(b, 160)}")
            s, b, seen = merge(n2, alice, tries=3)
            record("RV12", s != 200, f"alice merges #{n2} with no approval -> {s} {brief(b, 160)}")
            s, rv, _ = review(bot_limited, n2, "APPROVED", "Approved by the bot", label="review APPROVED on alice's PR")
            record("RV12", None, f"bot APPROVED on alice's #{n2} with the limited token -> {s}, official {rv.get('official') if isinstance(rv, dict) else brief(rv, 160)}, state {rv.get('state') if isinstance(rv, dict) else ''}")
            s, prv, _ = call("GET", f"{R}/pulls/{n2}", token=alice)
            record("RV12", None, f"PR #{n2} after the bot's approval: mergeable {prv.get('mergeable') if isinstance(prv, dict) else prv}")
            s, b, seen = merge(n2, alice)
            record("RV12", None, f"alice merges #{n2} after the bot's approval -> {s} {brief(b, 160)} (attempts {seen}); the bot's approval counts toward branch protection: {s == 200}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    lines = [f"### Review rows (Forgejo {version})", "", "| Row | Result | Detail |", "| --- | --- | --- |"]
    for row, entries in f.rows.items():
        for passed, detail in entries:
            mark = "pass" if passed else ("note" if passed is None else "**fail**")
            lines.append(f"| {row} | {mark} | {detail.replace('|', '/')} |")
    summary = "\n".join(lines) + "\n"
    print(summary)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as fh:
            fh.write(summary)
    failed = [row for row, entries in f.rows.items() if any(p is False for p, _ in entries)]
    print("FAILED ROWS:", failed or "none")
    return 0


if __name__ == "__main__":
    sys.exit(main())
