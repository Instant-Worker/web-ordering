#!/usr/bin/env python3
"""Parse and validate an agent-channel envelope.

Usage:
  envelope.py check <file>            validate one message file, exit 1 on error
  envelope.py fields <file>           print key=value lines for the header
  envelope.py turn <file>             print the value of `turn` (or nothing)
  envelope.py header --from hermes --to claude --kind ask --ref '#166' \
      --thread pr/166 --turn claude --need reply --by '2026-10-18 10:00 WIB'

The header is a flat `key: value` block inside an HTML comment:

  <!-- agent-channel
  from: hermes
  to: claude
  ...
  -->

Nothing else in the body is interpreted here. A missing or malformed header is an
error: the reader must be able to tell "no envelope" from "envelope I cannot read".
"""

import re
import sys

FIELDS = ("from", "to", "kind", "ref", "thread", "turn", "need", "by")
REQUIRED = ("from", "to", "kind", "ref", "thread", "turn", "need")
ACTORS = {"hermes", "claude", "codex", "jamal"}
KINDS = {"ask", "answer", "handoff", "review", "decision", "note"}
NEEDS = {"reply", "action", "none", "decision"}
TURNS = ACTORS | {"none"}

HEADER_RE = re.compile(
    r"<!--\s*agent-channel\s*\n(?P<body>.*?)\n\s*-->",
    re.DOTALL,
)
BY_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2} WIB$")


def parse(text):
    """Return (fields, errors). fields is a dict of the header keys found."""
    match = HEADER_RE.search(text)
    if not match:
        return {}, ["no agent-channel header found"]
    fields = {}
    errors = []
    for line in match.group("body").splitlines():
        line = line.strip()
        if not line:
            continue
        if ":" not in line:
            errors.append("header line without a colon: %r" % line)
            continue
        key, _, value = line.partition(":")
        key = key.strip().lower()
        if key not in FIELDS:
            continue  # unknown keys are ignored on purpose, so the format can grow
        fields[key] = value.strip()

    for key in REQUIRED:
        if not fields.get(key):
            errors.append("missing required field: %s" % key)

    who = fields.get("from")
    if who and who not in ACTORS:
        errors.append("from: %r is not one of %s" % (who, sorted(ACTORS)))
    to = fields.get("to")
    if to and to != "all":
        for name in [part.strip() for part in to.split(",")]:
            if name and name not in ACTORS:
                errors.append("to: %r is not one of %s" % (name, sorted(ACTORS)))
    kind = fields.get("kind")
    if kind and kind not in KINDS:
        errors.append("kind: %r is not one of %s" % (kind, sorted(KINDS)))
    need = fields.get("need")
    if need and need not in NEEDS:
        errors.append("need: %r is not one of %s" % (need, sorted(NEEDS)))
    turn = fields.get("turn")
    if turn and turn not in TURNS:
        errors.append("turn: %r is not one of %s" % (turn, sorted(TURNS)))
    by = fields.get("by")
    if by and not BY_RE.match(by):
        errors.append("by: %r is not 'YYYY-MM-DD HH:MM WIB'" % by)

    # The two combinations that make a message impossible to act on.
    if kind == "note" and need not in (None, "none"):
        errors.append("a note cannot have need: %s" % need)
    if kind == "note" and turn not in (None, "none"):
        errors.append("a note cannot hand the turn to %s" % turn)
    if kind in ("ask", "handoff", "review") and need == "none":
        errors.append("%s cannot have need: none — nobody would act on it" % kind)
    return fields, errors


def main(argv):
    if len(argv) < 2:
        print(__doc__.strip())
        return 2
    command = argv[1]

    if command == "header":
        fields = {}
        args = argv[2:]
        i = 0
        while i < len(args):
            key = args[i].lstrip("-")
            if key not in FIELDS:
                print("unknown field: %s" % key, file=sys.stderr)
                return 2
            fields[key] = args[i + 1]
            i += 2
        lines = ["<!-- agent-channel"]
        for key in FIELDS:
            if fields.get(key):
                lines.append("%s: %s" % (key, fields[key]))
        lines.append("-->")
        print("\n".join(lines))
        return 0

    if len(argv) < 3:
        print("missing file argument", file=sys.stderr)
        return 2
    path = argv[2]
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except OSError as error:
        print("cannot read %s: %s" % (path, error), file=sys.stderr)
        return 2

    fields, errors = parse(text)
    if command == "check":
        for error in errors:
            print("%s: %s" % (path, error), file=sys.stderr)
        if errors:
            return 1
        print("%s: ok (from=%s to=%s kind=%s turn=%s)"
              % (path, fields["from"], fields["to"], fields["kind"], fields["turn"]))
        return 0
    if command == "fields":
        for key in FIELDS:
            if fields.get(key):
                print("%s=%s" % (key, fields[key]))
        return 0 if not errors else 1
    if command == "turn":
        print(fields.get("turn", ""))
        return 0
    print("unknown command: %s" % command, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
