#!/usr/bin/env python3
"""Append one row to the Open table in docs/channel/QUEUE.md.

  queue_add.py --from hermes --to claude --kind ask --turn claude --need reply \
      --by '2026-10-18 12:00 WIB' --subject 'Read the contract' \
      --link docs/channel/README.md --body-file /tmp/msg.md

The row number is the highest number in the file plus one, so a row is never
renumbered and a reference to it stays true. The file is rewritten in place; the
caller commits it on `channel/queue`.
"""

import argparse
import datetime
import os
import re
import sys

QUEUE = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "docs", "channel", "QUEUE.md")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--from", dest="sender", required=True)
    parser.add_argument("--to", dest="recipient", required=True)
    parser.add_argument("--kind", required=True)
    parser.add_argument("--turn", required=True)
    parser.add_argument("--need", required=True)
    parser.add_argument("--by", default="")
    parser.add_argument("--subject", required=True)
    parser.add_argument("--link", required=True)
    parser.add_argument("--body-file")
    parser.add_argument("--path", default=QUEUE)
    args = parser.parse_args()

    with open(args.path, encoding="utf-8") as handle:
        text = handle.read()

    numbers = [int(match) for match in re.findall(r"^\|\s*(\d+)\s*\|", text, re.MULTILINE)]
    number = (max(numbers) + 1) if numbers else 1
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=7)))
    at = now.strftime("%Y-%m-%d %H:%M")

    def cell(value):
        return (value or "-").replace("|", "\\|")

    row = "| %d | %s | %s | %s | %s | %s | %s | %s | %s | %s | open |\n" % (
        number, at, cell(args.sender), cell(args.recipient), cell(args.kind),
        cell(args.turn), cell(args.need), cell(args.by), cell(args.subject), cell(args.link))

    marker = "\n## Closed\n"
    if marker not in text:
        print("QUEUE.md has no '## Closed' section to insert before", file=sys.stderr)
        return 1
    head, _, tail = text.partition(marker)
    if not head.endswith("\n"):
        head += "\n"
    text = head + row + marker + tail

    with open(args.path, "w", encoding="utf-8") as handle:
        handle.write(text)
    print("queued message #%d in %s" % (number, args.path))
    return 0


if __name__ == "__main__":
    sys.exit(main())
