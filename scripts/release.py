#!/usr/bin/env python3
"""Release this repository in one command.

    python scripts/release.py 2.25.0             # release it: every box that tracks it updates
    python scripts/release.py 2.25.0 --dry-run   # show what it would do, change nothing
    python scripts/release.py 1.0.0 --start-again   # once: a lower number, never used before

It releases `main` as it is, once the Validate workflow has passed on it. It dates the
Unreleased sections of CHANGELOG.md, the controller's CHANGELOG.md and WHATS_NEW.md as this version,
sets the version in manifest.json, const.py, the controller's config.yaml and the README badge,
checks the result with the version and notes tests, commits it as "release: <version>", tags it
v<version>, pushes both and publishes the GitHub release, its notes taken from the changelog, with the
zip the Marketplace installs the integration from.

Numbers only go up. `--start-again` releases a lower one instead, as 1.0.0 followed 2.37.1: never a
number the changelog already has. What's new then keeps only the releases numbered up to it, since
the dashboard orders them by number; the changelogs keep everything.

It releases on REPOSITORY, the one repository every box installs from, and refuses when origin is
any other. Until December 2026 releases went to ChillingSilence/PHASE-Control first, where the
maintainer's rooms tried them, and `--public` then took them to REPOSITORY (`--sync` took commits
that ship nothing). That second step went when REPOSITORY became the only one.

It needs git, an authenticated GitHub CLI (`gh auth login`) and pytest. docs/RELEASING.md says
when to run it.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import release_notes  # noqa: E402

# The repository releases are made on, the one every box installs from
REPOSITORY = "Chill-Division/PHASE-Control"
BRANCH = "main"
WORKFLOW = "ci-validate.yml"
FIXES = "Bug fixes and improvements."

INTEGRATION = "custom_components/crop_steering"
MARKETPLACE = "hacs.json"  # what the Marketplace reads
MANIFEST = "custom_components/crop_steering/manifest.json"
CONST = "custom_components/crop_steering/const.py"
ADDON_CONFIG = "addons/f2_control/config.yaml"
README = "README.md"
CHANGELOG = "CHANGELOG.md"
ADDON_CHANGELOG = "addons/f2_control/CHANGELOG.md"
WHATS_NEW = "custom_components/crop_steering/WHATS_NEW.md"
FILES = (MANIFEST, CONST, ADDON_CONFIG, README, CHANGELOG, ADDON_CHANGELOG, WHATS_NEW)
CHECKS = (
    "tests/test_version_consistency.py",
    "tests/test_whats_new.py",
    "tests/test_release_notes.py",
)


class Refused(SystemExit):
    """A reason not to release. Nothing has been pushed or published when it is raised."""


def version_tuple(version: str) -> tuple[int, int, int]:
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise Refused(f"'{version}' is not a version: use three numbers, like 2.25.0")
    major, minor, patch = (int(part) for part in version.split("."))
    return major, minor, patch


def check_number(version: str, now: str, start_again: bool, changelog: str) -> None:
    """Refuse a number that cannot follow `now`: one not above it, or with `start_again` one not
    below it, or one the changelog already has (a number is never reused)."""
    if start_again:
        if version_tuple(version) >= version_tuple(now):
            raise Refused(f"--start-again is for a number below {now}, not {version}")
        if re.search(rf"^## \[{re.escape(version)}\]", changelog, re.M):
            raise Refused(f"{version} was released before: a number is never reused")
    elif version_tuple(version) <= version_tuple(now):
        raise Refused(f"{version} is not newer than {now}")


# --------------------------------------------------------------------------- the edits
def _replace_one(text: str, pattern: str, new: str, where: str) -> str:
    """Replace the one match of `pattern`'s group 1 with `new`, leaving the rest of the file
    byte for byte, its line endings included."""
    matches = list(re.finditer(pattern, text, re.M))
    if len(matches) != 1:
        raise Refused(f"{where}: expected one version to set, found {len(matches)}")
    start, end = matches[0].span(1)
    return text[:start] + new + text[end:]


def set_versions(files: dict[str, str], version: str) -> dict[str, str]:
    out = dict(files)
    out[MANIFEST] = _replace_one(
        files[MANIFEST], r'^\s*"version":\s*"([^"]+)"', version, MANIFEST
    )
    out[CONST] = _replace_one(
        files[CONST], r'^SOFTWARE_VERSION = "([^"]+)"', version, CONST
    )
    out[ADDON_CONFIG] = _replace_one(
        files[ADDON_CONFIG], r'^version:\s*"?([0-9.]+)"?\s*$', version, ADDON_CONFIG
    )
    out[README] = _replace_one(
        files[README], r"badge/Release-(\d+\.\d+\.\d+)-", version, README
    )
    return out


def _section(text: str, heading: str, level: str) -> tuple[int, int] | None:
    """(start, end) of the section under an exact heading line, up to the next heading of the
    same level; None when there is no such heading."""
    match = re.search(rf"^{re.escape(heading)}[ \t]*\r?\n", text, re.M)
    if not match:
        return None
    following = re.search(rf"^{re.escape(level)} ", text[match.end() :], re.M)
    end = match.end() + following.start() if following else len(text)
    return match.start(), end


def date_changelog(text: str, version: str, day: str) -> str:
    span = _section(text, "## [Unreleased]", "##")
    # What changed, for anyone, comes first, under no heading of its own; the technical notes follow.
    summary = (
        re.split(r"^### ", text[span[0] : span[1]], maxsplit=1, flags=re.M)[0] if span else ""
    )
    if span is None or not re.search(r"^- ", summary, re.M):
        raise Refused(
            f"{CHANGELOG} has no '## [Unreleased]' section that says what this release changes "
            "before its technical notes: write it there first"
        )
    start, end = span
    body = text[start:end].split("\n", 1)[1].lstrip("\n")
    opening = f"Integration and controller **{version}**.\n\n"
    return f"{text[:start]}## [{version}] - {day}\n\n{opening}{body}{text[end:]}"


def date_addon_changelog(text: str, version: str) -> str:
    pair = f"Pair with integration {version}."
    span = _section(text, "# Unreleased", "#")
    if span is None:  # nothing was written for the controller
        return f"# {version}\n\n{pair}\n\n{text}"
    start, end = span
    body = text[start:end].split("\n", 1)[1].lstrip("\n")
    return f"{text[:start]}# {version}\n\n{pair}\n\n{body}{text[end:]}"


def drop_numbered_above(text: str, version: str) -> str:
    """WHATS_NEW.md without its sections numbered above `version`, which the dashboard, ordering
    releases by number, would put ahead of it."""
    keep, lines = True, []
    for line in text.splitlines(keepends=True):
        heading = re.match(r"^## (\d+\.\d+\.\d+) - ", line)
        if heading:
            keep = version_tuple(heading[1]) <= version_tuple(version)
        elif re.match(r"^#{1,2} ", line):
            keep = True
        if keep:
            lines.append(line)
    return "".join(lines).rstrip("\n") + "\n"


def date_whats_new(text: str, version: str, day: str) -> str:
    heading = f"## {version} - {day}"
    span = _section(text, "## Unreleased", "##")
    if span is None:  # nothing a grower would notice
        first = re.search(r"^## \d+\.\d+\.\d+ - ", text, re.M)
        at = first.start() if first else len(text)
        return f"{text[:at]}{heading}\n\n- {FIXES}\n\n{text[at:]}"
    start, end = span
    items: list[str] = []
    for line in text[start:end].split("\n")[1:]:
        if line.startswith("- "):
            items.append(line)
        elif (
            line.startswith("  ") and line.strip() and items
        ):  # continues the line above
            items[-1] += "\n" + line
        elif line.strip():
            raise Refused(
                f"{WHATS_NEW}: the Unreleased section holds only '- ' lines, one per change; "
                f"found {line!r}"
            )
    fixes = f"- {FIXES}"
    items = [item for item in items if item != fixes] + (
        [fixes] if fixes in items else []
    )  # the small things together, last
    if not items:
        items = [fixes]
    return f"{text[:start]}{heading}\n\n" + "\n".join(items) + f"\n\n{text[end:]}"


def prepare(
    files: dict[str, str], version: str, day: str, start_again: bool = False
) -> dict[str, str]:
    """Every file the release commit changes, as it will be. Pure: `files` maps each path in
    FILES to its current text."""
    out = set_versions(files, version)
    out[CHANGELOG] = date_changelog(files[CHANGELOG], version, day)
    out[ADDON_CHANGELOG] = date_addon_changelog(files[ADDON_CHANGELOG], version)
    out[WHATS_NEW] = date_whats_new(files[WHATS_NEW], version, day)
    if start_again:
        out[WHATS_NEW] = drop_numbered_above(out[WHATS_NEW], version)
    return out


def current_version(files: dict[str, str]) -> str:
    return json.loads(files[MANIFEST])["version"]


# --------------------------------------------------------------------------- git and GitHub
def run(*cmd: str, check: bool = True) -> str:
    result = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if check and result.returncode:
        raise Refused(
            f"`{' '.join(cmd)}` failed:\n{result.stderr.strip() or result.stdout.strip()}"
        )
    return result.stdout.strip()


def slug_of(url: str) -> str:
    match = re.search(r"github\.com[:/]([^/]+/[^/]+?)(?:\.git)?/?$", url)
    if not match:
        raise Refused(f"origin is not a GitHub repository: {url}")
    return match.group(1)


def origin_refusal(slug: str) -> str | None:
    """Why a release can't be made from this origin, or None. Releases are made on REPOSITORY
    alone. A clone still pointing at another repository (ChillingSilence/PHASE-Control, the first
    stop until December 2026) would release where boxes no longer install from."""
    if slug.lower() == REPOSITORY.lower():
        return None
    return (
        f"origin is {slug}, but releases are made on {REPOSITORY}. Point origin there first:"
        f" git remote set-url origin git@github.com:{REPOSITORY}.git"
    )


def ci_verdict(runs: list[dict], sha: str) -> str | None:
    """None when the newest Validate run on `sha` passed; otherwise why not."""
    mine = [r for r in runs if r.get("head_sha") == sha]
    if not mine:
        return f"Validate has not run on {sha[:12]}"
    newest = max(mine, key=lambda r: (r.get("run_number", 0), r.get("run_attempt", 0)))
    if newest.get("status") != "completed":
        return f"Validate is still running on {sha[:12]}: {newest.get('html_url')}"
    if newest.get("conclusion") != "success":
        return f"Validate {newest.get('conclusion')} on {sha[:12]}: {newest.get('html_url')}"
    return None


def require_ci(slug: str, sha: str) -> None:
    runs = json.loads(
        run(
            "gh",
            "api",
            f"repos/{slug}/actions/workflows/{WORKFLOW}/runs?head_sha={sha}&per_page=50",
        )
    )["workflow_runs"]
    verdict = ci_verdict(runs, sha)
    if verdict:
        raise Refused(f"{verdict}. Release once it has passed.")


def integration_zip(tag: str, folder: Path) -> Path:
    """The integration at `tag`, as the Marketplace installs it: the file hacs.json names, with the
    integration's files at its top, because it is unpacked into the integration's own folder. They come
    from the tagged commit, whatever the working tree or this machine's line endings are."""
    name = json.loads(run("git", "show", f"{tag}:{MARKETPLACE}")).get("filename")
    if not name:
        raise Refused(f"{MARKETPLACE} names no file for the Marketplace to install")
    package = folder / name
    run(
        "git",
        "-c",
        "core.autocrlf=false",
        "archive",
        "--format=zip",
        f"--output={package}",
        f"{tag}:{INTEGRATION}",
    )
    return package


def publish_release(slug: str, version: str, changelog: str, package: Path) -> str:
    """Publish the release of a pushed tag, and return its address. gh keeps the release a draft until
    its zip is uploaded, and deletes the draft if that fails: the Marketplace installs from the zip,
    so a release without it would be offered to every box and install on none."""
    notes = package.with_name("notes.md")
    notes.write_text(
        release_notes.notes(changelog, version, f"https://github.com/{slug}"),
        encoding="utf-8",
    )
    return run(
        "gh",
        "release",
        "create",
        f"v{version}",
        str(package),
        "--repo",
        slug,
        "--title",
        version,
        "--notes-file",
        str(notes),
        "--latest",
        "--verify-tag",
    )


def release_exists(slug: str, tag: str) -> bool:
    found = subprocess.run(
        ["gh", "api", f"repos/{slug}/releases/tags/{tag}"],
        cwd=ROOT,
        capture_output=True,
    )
    return found.returncode == 0


def read_files() -> dict[str, str]:
    # newline="" keeps every file's line endings as they are (LF; tests/test_line_endings.py)
    return {
        path: (ROOT / path).open(encoding="utf-8", newline="").read() for path in FILES
    }


def write_files(files: dict[str, str]) -> None:
    for path, text in files.items():
        with (ROOT / path).open("w", encoding="utf-8", newline="") as handle:
            handle.write(text)


def checks_pass() -> bool:
    env = dict(os.environ, PYTEST_DISABLE_PLUGIN_AUTOLOAD="1")
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *CHECKS],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    if result.returncode:
        print(result.stdout[-3000:] or result.stderr[-3000:])
    return result.returncode == 0


# --------------------------------------------------------------------------- the release
def release_here(version: str, dry_run: bool, start_again: bool = False) -> None:
    version_tuple(version)
    tag = f"v{version}"
    run("git", "fetch", "--quiet", "--tags", "origin", BRANCH)
    slug = slug_of(run("git", "remote", "get-url", "origin"))
    why = origin_refusal(slug)
    if why:
        raise Refused(why)
    if run("git", "ls-remote", "--tags", "origin", f"refs/tags/{tag}"):
        if release_exists(slug, tag):
            raise Refused(
                f"{tag} is already released on {slug}: a number is never reused"
            )
        # The last run pushed the tag and stopped before publishing its release: finish that.
        changelog = run("git", "show", f"{tag}:{CHANGELOG}")
        if dry_run:
            print(f"Would publish the release for the already pushed {tag} on {slug}")
            return
        with tempfile.TemporaryDirectory() as folder:
            package = integration_zip(tag, Path(folder))
            url = publish_release(slug, version, changelog, package)
        print(f"Released {version} on {slug}: {url}")
        return
    if run("git", "rev-parse", "--abbrev-ref", "HEAD") != BRANCH:
        raise Refused(f"check out {BRANCH} first")
    if run("git", "status", "--porcelain"):
        raise Refused("the working tree has changes: commit or stash them first")
    sha = run("git", "rev-parse", "HEAD")
    if sha != run("git", "rev-parse", f"origin/{BRANCH}"):
        raise Refused(f"{BRANCH} is not origin/{BRANCH}: pull (or push) first")
    files = read_files()
    now = current_version(files)
    check_number(version, now, start_again, files[CHANGELOG])
    if run("git", "tag", "--list", tag):
        raise Refused(
            f"{tag} exists here but not on origin: delete it (git tag -d {tag})"
        )
    try:
        require_ci(slug, sha)
    except Refused as why:
        if not dry_run:
            raise
        print(f"(a real run would stop here: {why})")

    day = date.today().isoformat()
    after = prepare(files, version, day, start_again)
    write_files(after)
    try:
        if not checks_pass():
            raise Refused("the version and notes checks failed on the release commit")
        if dry_run:
            print(run("git", "diff", "--stat"))
            print(f"\nRelease notes for v{version} on {slug}:\n")
            print(
                release_notes.notes(
                    after[CHANGELOG], version, f"https://github.com/{slug}"
                )
            )
            return
        run("git", "add", *FILES)
        run("git", "commit", "--quiet", "-m", f"release: {version}")
    finally:
        if dry_run or run("git", "rev-parse", "HEAD") == sha:  # nothing committed
            write_files(files)
            run("git", "reset", "--quiet", "--", *FILES)
    run("git", "tag", "-a", tag, "-m", version)
    with tempfile.TemporaryDirectory() as folder:
        try:
            # Built before the push: a version that can't be packed never reaches origin
            package = integration_zip(tag, Path(folder))
            run(
                "git",
                "push",
                "--atomic",
                "origin",
                f"HEAD:refs/heads/{BRANCH}",
                f"refs/tags/{tag}",
            )
        except Refused:  # nothing reached origin: take back the local commit and tag too
            run("git", "tag", "-d", tag)
            run("git", "reset", "--quiet", "--hard", sha)
            raise
        url = publish_release(slug, version, after[CHANGELOG], package)
    print(f"Released {version} on {slug}: {url}")
    print("Every box that tracks this repository is offered it now.")
    if start_again:
        print(
            f"The Marketplace offers {version} to no box on {now}, a higher number: there, Install "
            "another version picks it. The Supervisor offers the controller app."
        )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("version", nargs="?", help="the new version, e.g. 2.25.0")
    parser.add_argument("--dry-run", action="store_true", help="change nothing")
    parser.add_argument(
        "--start-again",
        action="store_true",
        help="release a number below the last one, never used before (1.0.0 after 2.37.1)",
    )
    # Gone with the second repository, kept only to say so
    parser.add_argument(
        "--public", "--sync", dest="retired", action="store_true", help=argparse.SUPPRESS
    )
    args = parser.parse_args(argv)
    if args.retired:
        parser.error(
            f"--public and --sync are gone. {REPOSITORY} is the only repository, and a release"
            " there is for everyone (docs/RELEASING.md)"
        )
    if not args.version:
        parser.error("the version to release, e.g. 2.25.0")
    sys.stdout.reconfigure(encoding="utf-8")  # the notes may carry emoji
    release_here(args.version.removeprefix("v"), args.dry_run, args.start_again)


if __name__ == "__main__":
    main()
