#!/usr/bin/env python3
"""Read an agent-channel thread.

  read.py issue 164
  read.py pr 166
  read.py queue

Prints one line per message, oldest first:

  <id>  <author>  from=<x> to=<y> kind=<k> turn=<t> need=<n>  <first line of prose>

then `turn: <agent>` for the last message that carried an envelope. A comment with
no header is printed as `kind=<none>` with the parse error under it, so a plain
comment is never silently dropped.
"""

import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from envelope import parse  # noqa: E402

REPO = os.environ.get("REPO", "Instant-Worker/web-ordering")


def gh_api(path, jq):
    out = subprocess.run(
        ["gh", "api", "--paginate", path, "--jq", jq],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        print("gh api %s failed: %s" % (path, (out.stderr or "").strip()), file=sys.stderr)
        return []
    rows = []
    for line in out.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


COMMENT_JQ = ".[] | {id: .id, user: .user.login, body: .body, at: .created_at}"
REVIEW_JQ = ".[] | {id: .id, user: .user.login, body: .body, at: .submitted_at}"


def thread_rows(kind, number):
    rows = gh_api("repos/%s/issues/%s/comments?per_page=100" % (REPO, number), COMMENT_JQ)
    if kind == "pr":
        rows += gh_api("repos/%s/pulls/%s/reviews?per_page=100" % (REPO, number), REVIEW_JQ)
    if kind == "issue":
        # A topic's FIRST message is the issue body (the file that opens the topic), not a comment.
        # Without this a freshly opened topic reads as an empty thread and its `turn:` is never seen.
        body = gh_api("repos/%s/issues/%s" % (REPO, number),
                      '{id: ("body-" + (.number|tostring)), user: .user.login, body: .body, at: .created_at}')
        if body and (body[0].get("body") or "").find("<!-- agent-channel") >= 0:
            rows = body + rows
    rows.sort(key=lambda row: row.get("at") or "")
    return rows


def first_prose(body):
    for raw in body.splitlines():
        line = raw.strip()
        if not line or line.startswith("<!--") or line.endswith("-->"):
            continue
        if line.split(":", 1)[0] in ("from", "to", "kind", "ref", "thread", "turn", "need", "by"):
            continue
        return line
    return ""


def read_thread(kind, number):
    rows = thread_rows(kind, number)
    if not rows:
        print("(no messages)")
        print("turn: none")
        return
    last_turn = "none"
    for row in rows:
        body = row.get("body") or ""
        fields, errors = parse(body)
        prose = first_prose(body)[:110]
        if fields:
            print("%s  %s  from=%s to=%s kind=%s turn=%s need=%s  %s" % (
                row.get("id"), row.get("user"), fields.get("from"), fields.get("to"),
                fields.get("kind"), fields.get("turn"), fields.get("need"), prose))
            last_turn = fields.get("turn") or last_turn
        else:
            print("%s  %s  kind=<none>  %s" % (row.get("id"), row.get("user"), prose))
            for error in errors:
                print("    ! %s" % error)
    print("turn: %s" % last_turn)


def main(argv):
    if len(argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    if argv[1] == "queue":
        out = subprocess.run(["git", "show", "origin/channel/queue:docs/channel/QUEUE.md"],
                             capture_output=True, text=True)
        if out.returncode != 0:
            print("no channel/queue branch yet", file=sys.stderr)
            return 1
        text = out.stdout
        start = text.find("## Open")
        end = text.find("## Closed")
        print(text[start:end].rstrip() if start >= 0 else text)
        return 0
    if argv[1] not in ("issue", "pr") or len(argv) < 3:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    read_thread(argv[1], argv[2])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
