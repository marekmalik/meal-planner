#!/usr/bin/env python3
"""Keep development off the branch that holds the released versions.

One file decides it for everybody: the plugin's Claude hooks import it, and a copy vendored into the
project (.claude/ai-development/vendor/git-discipline/) runs from the project's own pre-commit hook,
which also stops a commit made in an editor or a terminal.

The guard is on when .claude/ai-development/release-workflow.json names a `publishTo` branch other
than `trunk` and the trunk exists, locally or on origin. Without that it allows everything, so it
can be installed before the two branches are.

Usage:
  work_branch.py pre-commit           exit 1 with the way out when the commit does not belong here
  work_branch.py status [--cwd DIR]   print the state as JSON

GIT_DISCIPLINE_BRANCH=skip lets one commit through the pre-commit check.
Only python3 stdlib. Nothing here reaches the network, forces a switch, stashes or deletes.
"""
import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

CONFIG = Path(".claude") / "ai-development" / "release-workflow.json"
HOTFIX = "hotfix/"
# Where uncommitted changes go when they cannot be carried to the trunk.
PARKED = "wip/"
# Git keeps one of these while an operation waits for its next step; HEAD is not ours to move then.
IN_PROGRESS = ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply")


def git(cwd, *args, timeout=5):
    """Return (exit code, stdout, stderr). A git that cannot run counts as a failed command."""
    env = dict(os.environ, LC_ALL="C", GIT_OPTIONAL_LOCKS="0")
    try:
        out = subprocess.run(["git", *args], cwd=str(cwd), env=env, capture_output=True,
                             text=True, errors="surrogateescape", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as err:
        return 1, "", str(err)
    return out.returncode, out.stdout, out.stderr


def nearest_dir(path):
    """The path itself when it is a directory, else the nearest parent that exists."""
    path = Path(path)
    while not path.is_dir() and path != path.parent:
        path = path.parent
    return path


def find_config(start, top):
    """The release config at or above `start`, never above the repository root."""
    start, top = Path(start).resolve(), Path(top).resolve()
    for directory in (start, *start.parents):
        if (directory / CONFIG).is_file():
            return directory / CONFIG
        if directory == top:
            break
    return None


class WorkBranch:
    """The guard's view of the repository that holds `where`."""

    def __init__(self, where):
        self.cwd = nearest_dir(where)
        self.trunk = self.published = ""
        self.config = {}
        self.base = None
        code, out, _ = git(self.cwd, "rev-parse", "--show-toplevel")
        self.top = Path(out.rstrip("\n")) if code == 0 and out.strip() else None
        if self.top is None:
            return
        path = find_config(self.cwd, self.top)
        if path is None:
            return
        try:
            self.config = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.config = {}
        if not isinstance(self.config, dict):
            self.config = {}
        self.base = path.parents[2]
        trunk, published = self.config.get("trunk"), self.config.get("publishTo")
        if isinstance(trunk, str) and isinstance(published, str) and trunk and published and trunk != published:
            self.trunk, self.published = trunk, published

    # -- facts -----------------------------------------------------------------------------------

    def has_ref(self, ref):
        return git(self.cwd, "show-ref", "--verify", "--quiet", ref)[0] == 0

    def trunk_refs(self):
        refs = ("refs/heads/" + self.trunk, "refs/remotes/origin/" + self.trunk)
        return [r for r in refs if self.has_ref(r)]

    def on(self):
        """True when this repository has the two branches, so there is something to guard."""
        return bool(self.trunk) and bool(self.trunk_refs())

    def branch(self):
        code, out, _ = git(self.cwd, "symbolic-ref", "--short", "HEAD")
        return out.strip() if code == 0 else ""

    def in_progress(self):
        code, out, _ = git(self.cwd, "rev-parse", "--absolute-git-dir")
        if code != 0:
            return False
        folder = Path(out.strip())
        return any((folder / name).exists() for name in IN_PROGRESS) or self.squashed_hotfix(folder)

    def squashed_hotfix(self, folder):
        """True after `git merge --squash hotfix/…`: the fix is staged and waits for its commit. Git
        leaves no MERGE_HEAD then, only a message that names the squashed commits."""
        try:
            message = (folder / "SQUASH_MSG").read_text(encoding="utf-8", errors="replace")
        except OSError:
            return False
        tips = git(self.cwd, "for-each-ref", "--format=%(objectname)", "refs/heads/" + HOTFIX,
                   "refs/remotes/origin/" + HOTFIX)[1].split()
        return any(commit in tips for commit in re.findall(r"^commit ([0-9a-f]{40,64})", message, re.M))

    def guarded(self):
        """True when HEAD is the published branch and nothing is half done on it."""
        return self.on() and self.branch() == self.published and not self.in_progress()

    def urgent(self, rev="HEAD"):
        """True when the published branch has commits the trunk lacks: an urgent fix landed there
        and was not brought back yet. Its release is committed on the published branch."""
        return not any(git(self.cwd, "merge-base", "--is-ancestor", rev, ref)[0] == 0
                       for ref in self.trunk_refs())

    def same_commit(self, rev):
        """True when `rev` is the trunk's own tip, so a branch started there misses nothing."""
        code, tip, _ = git(self.cwd, "rev-parse", "-q", "--verify", rev + "^{commit}")
        return code == 0 and any(git(self.cwd, "rev-parse", ref)[1] == tip for ref in self.trunk_refs())

    def may_start_from_published(self, name):
        """Branches that belong on top of a release: an urgent fix, a maintenance line, and the
        place for changes a switch could not carry."""
        lines = self.config.get("releaseBranches")
        patterns = [p for p in lines if isinstance(p, str)] if isinstance(lines, list) else []
        return name.startswith((HOTFIX, PARKED)) or any(fnmatch.fnmatch(name, p) for p in patterns)

    # -- the files of a release ------------------------------------------------------------------

    def _units(self):
        units = self.config.get("units")
        return [u for u in units.values() if isinstance(u, dict)] if isinstance(units, dict) else []

    def _relative(self, name):
        """A configured path as git prints it: relative to the repository root."""
        return os.path.relpath(os.path.join(str(self.base.resolve()), name), str(self.top.resolve()))

    def release_files(self):
        """(changelogs and version files, fragment folders), relative to the repository root."""
        files, folders = set(), set()
        for unit in self._units():
            if isinstance(unit.get("changelog"), str):
                files.add(self._relative(unit["changelog"]))
            version = unit.get("version")
            for place in version if isinstance(version, list) else [version]:
                name = place.get("file") if isinstance(place, dict) else place
                if isinstance(name, str):
                    files.add(self._relative(name))
            if isinstance(unit.get("fragments"), str):
                folders.add(self._relative(unit["fragments"]).rstrip("/") + "/")
        return files, folders

    def only_release(self, changes):
        """True when every (status, path) belongs to a release commit: a changelog, a version file,
        or a fragment the release consumed."""
        files, folders = self.release_files()
        return all(path in files or (status == "D" and any(path.startswith(f) for f in folders))
                   for status, path in changes)

    def changes(self, staged_only):
        """Tracked changes as (status letter, path)."""
        args = ["diff", "--name-status", "--no-renames", "-z"] + (["--cached"] if staged_only else []) + ["HEAD"]
        fields = git(self.cwd, *args)[1].split("\0")
        return list(zip(fields[0::2], fields[1::2]))

    # -- the switch ------------------------------------------------------------------------------

    def switch(self):
        """Move HEAD and the uncommitted changes to the trunk. Return (moved, git's own words).

        A plain `git switch` keeps every uncommitted change, and refuses without touching a file
        when the trunk has another version of one of them. Ignored files need the flag: git treats them
        as expendable, and a local secrets file is not."""
        local = self.has_ref("refs/heads/" + self.trunk)
        args = [self.trunk] if local else ["-c", self.trunk, "--track", "origin/" + self.trunk]
        code, _, err = git(self.cwd, "switch", "--quiet", "--no-overwrite-ignore", *args, timeout=25)
        if self.branch() != self.trunk:
            return False, err.strip() or "git switch ended with %d" % code
        if local and self.has_ref("refs/remotes/origin/" + self.trunk):
            # Already fetched commits only. Diverged or in the way of a local change: left as it is.
            git(self.cwd, "merge", "--quiet", "--ff-only", "--no-overwrite-ignore",
                "refs/remotes/origin/" + self.trunk, timeout=25)
        return True, ""

    # -- words -----------------------------------------------------------------------------------

    def hotfix_command(self):
        return "git switch -c %s<name> origin/%s" % (HOTFIX, self.published)

    def no_switch_reason(self, err):
        """Why the switch did not happen and what to do, from git's message."""
        if "already" in err and "worktree" in err or "already checked out" in err:
            return ("%s is checked out in another worktree (`git worktree list`). Work there, or start a branch here "
                    "with `git switch -c <type>/<name> %s`." % (self.trunk, self.trunk))
        if "would be overwritten" in err:
            return ("uncommitted changes here touch files that differ on %s, so git refused and nothing moved. Put them "
                    "on a branch of their own with `git switch -c %s<name>`, commit, then cherry-pick that commit on "
                    "%s. Never discard them." % (self.trunk, PARKED, self.trunk))
        return "git said: %s" % " ".join(err.split())[:300]

    def urgent_reason(self):
        return ("%s holds a commit that %s does not have, usually an urgent fix that was not brought back. Release it "
                "with cut-release when it has no version yet, then run `git switch %s && git merge origin/%s` and push "
                "%s." % (self.published, self.trunk, self.trunk, self.published, self.trunk))


def pre_commit():
    if os.environ.get("GIT_DISCIPLINE_BRANCH") == "skip":
        return 0
    repo = WorkBranch(os.getcwd())
    if not repo.guarded():
        return 0
    if repo.urgent() and repo.only_release(repo.changes(staged_only=True)):
        return 0
    sys.stderr.write(
        "git-discipline: this commit was stopped. %s holds released versions only, and work is committed on %s.\n"
        "Your changes are untouched. Take them along and commit there:\n\n"
        "    git switch %s\n\n"
        "An urgent fix that cannot wait for the next release starts with `%s`.\n"
        % (repo.published, repo.trunk, repo.trunk, repo.hotfix_command()))
    return 1


def status(cwd):
    repo = WorkBranch(cwd)
    on = repo.on()
    print(json.dumps({"on": on, "trunk": repo.trunk, "publishTo": repo.published, "branch": repo.branch(),
                      "guarded": on and repo.guarded(), "urgent": on and repo.guarded() and repo.urgent()}))
    return 0


def main(argv):
    if argv[:1] == ["pre-commit"]:
        try:
            return pre_commit()
        except Exception as err:  # a fault in the guard never blocks somebody's commit
            sys.stderr.write("git-discipline: the branch check did not run (%s)\n" % err)
            return 0
    if argv[:1] == ["status"]:
        return status(argv[2] if argv[1:2] == ["--cwd"] and len(argv) > 2 else os.getcwd())
    sys.stderr.write(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
