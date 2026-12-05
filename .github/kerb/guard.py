#!/usr/bin/env python3
"""The unattended refresh's guard (ADR 0019 §5): in the Pages checkout, stage everything (`git add -A`, so a new
untracked file is caught too) and fail on any staged path outside the five a refresh may change.
Run: python3 -I .github/kerb/guard.py PAGES_DIR   (published into the Pages repo by tools/deploy_pages.sh)
"""
import subprocess
import sys

ALLOWED = ("data/triggers.json", "data/events.json", "data/meta.json", "sw.js", ".github/kerb/events.csv")


def outside(pages_dir):
    """Stage every change in pages_dir and return the staged paths a refresh may not touch."""
    subprocess.run(["git", "-C", pages_dir, "add", "-A"], check=True)
    names = subprocess.run(["git", "-C", pages_dir, "diff", "--cached", "--name-only"], check=True,
                           capture_output=True, text=True).stdout.splitlines()
    return [n for n in names if n not in ALLOWED]


if __name__ == "__main__":
    found = outside(sys.argv[1])
    for n in found:
        print("not allowed in an unattended refresh:", n)
    sys.exit(1 if found else 0)
