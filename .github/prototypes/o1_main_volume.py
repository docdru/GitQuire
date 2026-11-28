import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

O1 = os.environ.get("O1_URL", "http://127.0.0.1:8500").rstrip("/")
os.environ["HOSTS_URL"] = O1
os.environ["WIKIS_URL"] = O1
os.environ["HOSTS_CONTAINER"] = os.environ.get("O1_CONTAINER", "gq-o1")

import forgejo_rows as f
import h5_forgejo as h
import h5_hosts as hh
import pp_rows as pp

NAME = os.environ["HOSTS_CONTAINER"]
VOLUME = "gq-o1"
PORT = 8500
MAIN_IMAGE = os.environ.get("MAIN_IMAGE", "ghcr.io/docdru/gitquire:latest")
BRANCH_IMAGE = "gitquire:ci"
FAKE = hh.FAKE
check = h.check


def prepare():
    status, body, _ = f.call("POST", "/orgs/team/repos", {
        "name": "o1", "private": True, "auto_init": True, "default_branch": "main",
    }, auth=f.ADMIN)
    if status not in (201, 409):
        raise RuntimeError(f"create team/o1: {status} {body}")
    for user in ("alice", "gitquire-bot"):
        f.call("PUT", f"/repos/team/o1/collaborators/{user}", {"permission": "admin"}, auth=f.ADMIN)
    status, token = f.make_token("gitquire-bot", "wiki-o1", ["write:repository"],
                                 repositories=[{"owner": "team", "name": "o1"}])
    if status != 201:
        raise RuntimeError(f"limited token for team/o1: {status} {token}")
    status, app, _ = f.call("POST", "/user/applications/oauth2", {
        "name": "GitQuire O1", "redirect_uris": [O1 + "/auth/forgejo/callback"], "confidential_client": True,
    }, auth=f.ADMIN)
    if status != 201:
        raise RuntimeError(f"oauth app: {status} {app}")
    for secret in (token["sha1"], app["client_secret"]):
        print("::add-mask::" + secret)
    hh.fake("/_fake/down", {"down": False})
    hh.fake("/_fake/access", {"login": "alice", "repo": "gamma", "level": "admin"})
    return token["sha1"], app["client_id"], app["client_secret"]


def main_env(client_id, client_secret):
    return {
        "NODE_EXTRA_CA_CERTS": "/ca/cert.pem", "GIT_SSL_CAINFO": "/ca/cert.pem",
        "PORT": str(PORT), "GITQUIRE_EXTERNAL_URL": O1,
        "GITQUIRE_SESSION_SECRET": "0123456789abcdef0123456789abcdef",
        "GITQUIRE_SMTP_URL": "smtp://127.0.0.1:2525?starttls=off",
        "GITQUIRE_MAIL_FROM": "wiki@example.org",
        "GITQUIRE_ANTHROPIC_BASE_URL": f"http://127.0.0.1:{pp.FAKE_AI_PORT}",
        "GITQUIRE_WIKIS": "on",
        "GITQUIRE_HOST": "forgejo",
        "GITQUIRE_HOST_URL": os.environ["FORGEJO_URL"],
        "GITQUIRE_HOST_CLIENT_ID": client_id,
        "GITQUIRE_HOST_CLIENT_SECRET": client_secret,
        "GITQUIRE_HOST_TOKEN": os.environ["BOT_TOKEN"],
        "GITQUIRE_ALLOWED_OWNERS": "team",
        "GITQUIRE_ADMINS": "alice",
        "GITQUIRE_HOSTS": "github",
        "GITQUIRE_HOST_GITHUB_URL": FAKE,
        "GITQUIRE_HOST_GITHUB_API_URL": FAKE + "/api/v3",
        "GITQUIRE_HOST_GITHUB_CLIENT_ID": "fake-client",
        "GITQUIRE_HOST_GITHUB_CLIENT_SECRET": "fake-secret",
        "GITQUIRE_HOST_GITHUB_APP_ID": "4242",
        "GITQUIRE_HOST_GITHUB_APP_PRIVATE_KEY_FILE": "/ca/app.pem",
        "GITQUIRE_HOST_GITHUB_ALLOWED_OWNERS": "team",
        "GITQUIRE_HOST_GITHUB_ADMINS": "alice",
    }


FIRST_HOST = {
    "GITQUIRE_HOST_URL": "GITQUIRE_HOST_FORGEJO_URL",
    "GITQUIRE_HOST_CLIENT_ID": "GITQUIRE_HOST_FORGEJO_CLIENT_ID",
    "GITQUIRE_HOST_CLIENT_SECRET": "GITQUIRE_HOST_FORGEJO_CLIENT_SECRET",
    "GITQUIRE_HOST_TOKEN": "GITQUIRE_HOST_FORGEJO_TOKEN",
    "GITQUIRE_ALLOWED_OWNERS": "GITQUIRE_HOST_FORGEJO_ALLOWED_OWNERS",
    "GITQUIRE_ADMINS": "GITQUIRE_HOST_FORGEJO_ADMINS",
}


def renamed(env):
    out = {}
    for name, value in env.items():
        if name in ("GITQUIRE_WIKIS", "GITQUIRE_HOST"):
            continue
        out[FIRST_HOST.get(name, name)] = value
    out["GITQUIRE_HOSTS"] = "forgejo," + env["GITQUIRE_HOSTS"]
    return out


def run(image, env, detach=True):
    h.docker("rm", "-f", NAME, check_ok=False)
    args = []
    for name, value in env.items():
        args += ["-e", f"{name}={value}"]
    mode = ["-d", "--name", NAME] if detach else ["--rm"]
    return subprocess.run(["docker", "run", *mode, "--network", "host", "-v", f"{VOLUME}:/data",
                           "-v", "/tmp/ca:/ca:ro", *args, image],
                          capture_output=True, text=True, timeout=300)


def ready(seconds=240):
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(O1 + "/readyz", timeout=5) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(1)
    return False


def paths():
    proc = subprocess.run(["docker", "run", "--rm", "-v", f"{VOLUME}:/data", "alpine", "sh", "-c",
                           "cd /data && find . -name .git -prune -o -print"],
                          capture_output=True, text=True)
    return set(line for line in proc.stdout.split("\n") if line)


def sign_in_both():
    alice = f.web_login("alice")
    status, detail = hh.door_round(alice, "/auth/forgejo/login?next=%2F")
    one = status == 302
    status, detail2 = hh.github_round(alice, "alice", "/auth/github/login?next=%2F")
    return alice, one and status == 302, f"{detail} {detail2}"


def opens(op, wiki):
    return hh.wait_for(lambda: hh.door_call("GET", f"/w/{wiki}/api/config", op)[0] == 200, 120, 2)


def listed(op):
    status, body, _ = hh.door_call("GET", "/api/front-door/wikis", op)
    wikis = body.get("wikis", []) if isinstance(body, dict) else []
    return status, sorted((w.get("fullName") or w.get("name"), w.get("state")) for w in wikis)


def mcp_names(token, path):
    agent = hh.Mcp(token, path)
    status, _ = agent.start()
    _, wikis = agent.call("list_wikis", {})
    return status, [w.get("wiki") for w in (wikis or {}).get("structuredContent", {}).get("wikis", [])]


def made_by_main(repo_token):
    alice, ok, detail = sign_in_both()
    check("O1 main", ok, f"alice signs in with Forgejo and GitHub on the main image -> {detail}")
    hh.door_round(alice, "/auth/forgejo/add-wiki?next=%2F")
    _, addable, _ = hh.door_call("GET", "/api/front-door/addable?host=forgejo", alice)
    repo = next((r for r in addable.get("repos", []) if r.get("name") == "o1"), {}) if isinstance(addable, dict) else {}
    status, made, _ = hh.door_call("POST", "/api/front-door/wikis", alice,
                                   {"host": "forgejo", "id": repo.get("id"), "token": repo_token})
    forgejo_key = made.get("wiki", {}).get("key") if isinstance(made, dict) else None
    check("O1 main", status == 201, f"forgejo/team/o1 added with its own token -> {status} {made}")
    hh.github_round(alice, "alice", "/auth/github/add-wiki?next=%2F")
    status, made, _ = hh.door_call("POST", "/api/front-door/wikis", alice, {"host": "github", "id": 502})
    check("O1 main", status == 201, f"github/team/gamma added -> {status} {made}")
    check("O1 main", opens(alice, "forgejo/team/o1") and opens(alice, "github/team/gamma"), "both wikis open")
    tokens = {}
    for key in ("forgejo", "github"):
        status, token, _ = hh.agents_token(alice, f"/auth/{key}/agents", f"o1 {key}")
        tokens[key] = token
        check("O1 main", status == 200 and token is not None, f"an agent token for {key} -> {status}")
    status, on, _ = hh.door_call("PUT", "/w/forgejo/team/o1/api/gitquire/mentions/email", alice, {"use": "account"})
    check("O1 main", status == 200 and isinstance(on, dict) and on.get("use") == "account",
          f"alice switches mention mail on (per-person file) -> {status} {on}")
    key = "sk-ant-api03-" + "o" * 40
    status, saved, _ = hh.door_call("PUT", "/w/github/team/gamma/api/gitquire/chat/keys/claude", alice, {"key": key})
    check("O1 main", status == 200, f"alice saves an AI key (sealed per-person file) -> {status} {saved}")
    status, created, _ = hh.door_call("POST", "/w/forgejo/team/o1/api/gitquire/drafts", alice,
                                      {"title": "O1 draft", "open": False})
    slug = created.get("draft", {}).get("slug") if isinstance(created, dict) else None
    check("O1 main", status == 201 and slug is not None, f"a draft in forgejo/team/o1 -> {status} {created}")
    return tokens, slug, forgejo_key


def found_by_branch(tokens, slug, forgejo_key, before):
    alice, ok, detail = sign_in_both()
    check("O1", ok, f"alice signs in with both hosts on the branch's image -> {detail}")
    status, names = listed(alice)
    check("O1", status == 200 and names == [("forgejo/team/o1", "on"), ("github/team/gamma", "on")],
          f"both wikis are listed and connected -> {status} {names}")
    check("O1", opens(alice, "forgejo/team/o1") and opens(alice, "github/team/gamma"), "both wikis open")
    for key, wiki in (("forgejo", "forgejo/team/o1"), ("github", "github/team/gamma")):
        if tokens.get(key) is None:
            check("O1", False, f"no {key} agent token from the main image")
            continue
        status, names = mcp_names(tokens[key], f"/mcp/{key}")
        check("O1", status == 200 and names == [wiki],
              f"the agent token made by the main image works at /mcp/{key} -> {status} {names}")
    status, mail, _ = hh.door_call("GET", "/w/github/team/gamma/api/gitquire/mentions/email", alice)
    check("O1", status == 200 and isinstance(mail, dict),
          f"the mention-mail answer reads in the GitHub wiki too -> {status} {mail}")
    status, mail, _ = hh.door_call("GET", "/w/forgejo/team/o1/api/gitquire/mentions/email", alice)
    check("O1", status == 200 and isinstance(mail, dict) and mail.get("use") == "account",
          f"alice's mention-mail switch is still on -> {status} {mail}")
    status, overview, _ = hh.door_call("GET", "/w/github/team/gamma/api/gitquire/chat", alice)
    claude = next((p for p in overview.get("providers", []) if p.get("id") == "claude"), {}) if isinstance(overview, dict) else {}
    check("O1", status == 200 and claude.get("key", {}).get("configured") is True,
          f"alice's AI key is still there -> {status} {claude.get('key')}")
    status, drafts, _ = hh.door_call("GET", "/w/forgejo/team/o1/api/gitquire/drafts", alice)
    check("O1", status == 200 and slug is not None and slug in json.dumps(drafts),
          f"the draft made by the main image is listed -> {status}")
    marker = f"o1-pulled-{int(time.time())}"
    status, _, _ = f.call("POST", "/repos/team/o1/contents/o1-pulled.md", {
        "content": base64.b64encode(f"# Pulled\n\n{marker}\n".encode()).decode(),
        "message": "O1: a commit on Forgejo", "branch": "main",
    }, auth=f.ADMIN)
    pulled = hh.wait_for(lambda: marker in h.docker("exec", NAME, "cat", f"/data/wikis/{forgejo_key}/o1-pulled.md",
                                                     check_ok=False).stdout, 180, 3)
    check("O1", bool(pulled), f"the wiki's own token, stored by the main image, still syncs: a commit on Forgejo reaches /data/wikis/{forgejo_key}/")
    h.docker("stop", "-t", "60", NAME, check_ok=False)
    after = paths()
    missing = sorted(before - after)
    check("O1", missing == [], f"every path on the volume is where it was ({len(before)} before, {len(after)} after); missing: {missing[:20]}")


def main():
    pp.fake_anthropic()
    repo_token, client_id, client_secret = prepare()
    h.docker("volume", "rm", "-f", VOLUME, check_ok=False)
    old = main_env(client_id, client_secret)
    digest = subprocess.run(["docker", "image", "inspect", "-f", "{{index .RepoDigests 0}} {{.Created}}", MAIN_IMAGE],
                            capture_output=True, text=True).stdout.strip()
    check("O1", None, f"main image {MAIN_IMAGE}: {digest}")
    proc = run(MAIN_IMAGE, old)
    check("O1 main", proc.returncode == 0 and ready(), f"the main image starts several wikis with main's settings {sorted(old)}")
    if not ready(5):
        print(h.docker("logs", "--tail", "60", NAME, check_ok=False).stderr)
        return
    tokens, slug, forgejo_key = made_by_main(repo_token)
    h.docker("stop", "-t", "60", NAME, check_ok=False)
    before = paths()
    check("O1", None, f"the main image left {len(before)} paths on the volume; top level: "
          f"{sorted(p for p in before if p.count('/') <= 2)}")

    refused = run(BRANCH_IMAGE, old, detach=False)
    out = refused.stdout + refused.stderr
    check("O1 O3", refused.returncode == 78 and "GITQUIRE_HOST_URL → GITQUIRE_HOST_FORGEJO_URL" in out
          and "GITQUIRE_WIKIS" in out,
          f"main's settings unchanged stop the branch's image (exit {refused.returncode}) and name the new names: "
          f"{[line for line in out.splitlines() if '→' in line][:12]}")
    check("O1", paths() == before, "refusing main's settings changed nothing on the volume")

    new = renamed(old)
    proc = run(BRANCH_IMAGE, new)
    started = proc.returncode == 0 and ready()
    check("O1", started, f"the branch's image starts on the volume with only renamed settings {sorted(new)}")
    if not started:
        print(h.docker("logs", "--tail", "80", NAME, check_ok=False).stdout[-4000:])
        return
    found_by_branch(tokens, slug, forgejo_key, before)


if __name__ == "__main__":
    try:
        main()
    finally:
        logs = h.docker("logs", "--tail", "120", NAME, check_ok=False)
        print("::group::gq-o1 log")
        print((logs.stdout + logs.stderr)[-12000:])
        print("::endgroup::")
        h.summary()
