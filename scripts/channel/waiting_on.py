#!/usr/bin/env python3
"""Which threads are waiting on one agent?

Reads every open `topic` issue and every open `channel/*` PR, takes each thread's
LAST message, and prints the ones whose `turn` names the agent asked for.

  waiting_on.py hermes
  waiting_on.py claude

A thread whose last message carries no envelope is listed as `turn=?` so it is
never invisible. An empty list is a normal answer, not an error.
"""

import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from envelope import parse  # noqa: E402

REPO = os.environ.get("REPO", "Instant-Worker/web-ordering")


def gh(args):
    out = subprocess.run(["gh"] + args, capture_output=True, text=True)
    if out.returncode != 0:
        print("gh %s failed: %s" % (" ".join(args), (out.stderr or "").strip()), file=sys.stderr)
        return []
    return [line for line in out.stdout.splitlines() if line.strip()]


def gh_json_stdout(args):
    """`gh ... --json` prints ONE JSON document (an array), not JSONL.

    Reading it line by line makes every line start with `[`, so nothing parses and `threads()`
    yields nothing — which is how `waiting-on.sh` used to answer "(nothing waiting on …)" forever.
    """
    out = subprocess.run(["gh"] + args, capture_output=True, text=True)
    if out.returncode != 0:
        print("gh %s failed: %s" % (" ".join(args), (out.stderr or "").strip()), file=sys.stderr)
        return []
    try:
        data = json.loads(out.stdout or "[]")
    except json.JSONDecodeError as error:
        print("gh %s printed unreadable JSON: %s" % (" ".join(args), error), file=sys.stderr)
        return []
    return data if isinstance(data, list) else []


def json_rows(args):
    rows = []
    for line in gh(args):
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


COMMENT_JQ = ".[] | {user: .user.login, body: .body, at: .created_at}"
REVIEW_JQ = ".[] | {user: .user.login, body: .body, at: .submitted_at}"


def last_message(kind, number):
    rows = json_rows(["api", "--paginate",
                      "repos/%s/issues/%s/comments?per_page=100" % (REPO, number), "--jq", COMMENT_JQ])
    if kind == "pr":
        rows += json_rows(["api", "--paginate",
                           "repos/%s/pulls/%s/reviews?per_page=100" % (REPO, number), "--jq", REVIEW_JQ])
    rows.sort(key=lambda row: row.get("at") or "")
    return rows[-1] if rows else None


def threads():
    """Every open issue and every open PR is a thread.

    Not only `--label topic`: Claude posts its envelope on whatever issue the work lives on (#163,
    #173), and scanning by label made a real `turn: hermes` message invisible.
    """
    for item in gh_json_stdout(["issue", "list", "--repo", REPO, "--state", "open",
                                "--limit", "100", "--json", "number,title"]):
        if isinstance(item, dict) and item.get("number"):
            yield "issue", str(item["number"]), item.get("title") or ""
    for item in gh_json_stdout(["pr", "list", "--repo", REPO, "--state", "open", "--limit", "100",
                                "--json", "number,title,headRefName"]):
        if isinstance(item, dict) and item.get("number"):
            yield "pr", str(item["number"]), item.get("title") or ""


def main(argv):
    if len(argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    who = argv[1]
    waiting = []
    for kind, number, title in threads():
        last = last_message(kind, number)
        if last is None:
            continue
        fields, _errors = parse(last.get("body") or "")
        turn = fields.get("turn", "?")
        if turn == who:
            waiting.append("%s %s  kind=%s need=%s last-by=%s  %s" % (
                kind, number, fields.get("kind"), fields.get("need"),
                last.get("user"), title[:80]))
    if waiting:
        print("\n".join(waiting))
    else:
        print("(nothing waiting on %s)" % who)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
