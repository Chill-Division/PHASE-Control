"""One command releases the repository (scripts/release.py): it dates the Unreleased notes, sets
every version and checks the result before anything is committed, pushed or published.

First the pure part: what the release commit will contain, and when to refuse. The version files are
the repository's own, so a change to their format that the release would miss fails here first. Then
whole releases, from a small clone to an origin beside it, with only GitHub stood in for: the zip the
Marketplace installs from has to be right and has to be there, or no box can update.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import release  # noqa: E402
import release_notes  # noqa: E402
from custom_components.crop_steering.whats_new import parse  # noqa: E402

REPO = "https://github.com/owner/repo"
DAY = "2026-10-01"
CHANGELOG = """# Changelog

Intro.

## [Unreleased]

Two changes.

- **A thing.** It is better.

### 🔧 Technical notes

- `thing.py`.

## [2.24.0] - 2026-09-26

Pair: **controller 2.24.0**.

- Older.
"""
ADDON = """# Unreleased

No change to the state file.

- **A thing.** `thing.py`.

# 2.24.0

Pair with integration 2.24.0.
"""
WHATS_NEW = """# What's new

The rules.

## Unreleased

- Bug fixes and improvements.
- Each zone does a new thing, which a grower would
  notice at once.

## 2.24.0 - 2026-09-26

- Older.
"""


def _files(**notes):
    files = release.read_files()
    files.update(
        {
            release.CHANGELOG: CHANGELOG,
            release.ADDON_CHANGELOG: ADDON,
            release.WHATS_NEW: WHATS_NEW,
        }
    )
    files.update(notes)
    return files


def test_every_version_is_set_and_nothing_else_moves():
    before = _files()
    old = release.current_version(before)
    after = release.prepare(before, "9.9.9", DAY)
    assert json.loads(after[release.MANIFEST])["version"] == "9.9.9"
    assert 'SOFTWARE_VERSION = "9.9.9"' in after[release.CONST]
    assert re.search(r'^version: "9\.9\.9"$', after[release.ADDON_CONFIG], re.M)
    assert "badge/Release-9.9.9-" in after[release.README]
    for path in (release.MANIFEST, release.CONST, release.ADDON_CONFIG, release.README):
        assert after[path].replace("9.9.9", old) == before[path], path


def test_a_release_changes_no_line_endings():
    """A rewrite that switched a file's line endings would change every line of it."""
    before = _files()
    after = release.prepare(before, "9.9.9", DAY)
    for path in before:
        assert after[path].count("\r\n") == before[path].count("\r\n"), path


def test_the_unreleased_notes_become_the_release():
    after = release.prepare(_files(), "9.9.9", DAY)
    changelog = after[release.CHANGELOG]
    assert "## [Unreleased]" not in changelog
    assert (
        f"## [9.9.9] - {DAY}\n\nIntegration and controller **9.9.9**.\n\nTwo changes."
        in changelog
    )
    assert changelog.index("## [9.9.9]") < changelog.index("## [2.24.0]")
    notes = release_notes.notes(changelog, "9.9.9", REPO)
    assert (
        notes.startswith("Integration and controller **9.9.9**.")
        and "**A thing.**" in notes
    )
    addon = after[release.ADDON_CHANGELOG]
    assert addon.startswith(
        "# 9.9.9\n\nPair with integration 9.9.9.\n\nNo change to the state file."
    )
    assert "# 2.24.0" in addon


def test_whats_new_is_dated_with_the_small_things_last():
    text = release.prepare(_files(), "9.9.9", DAY)[release.WHATS_NEW]
    newest = parse(text)[0]
    assert (newest["version"], newest["date"]) == ("9.9.9", DAY)
    assert newest["items"] == [
        "Each zone does a new thing, which a grower would notice at once.",
        "Bug fixes and improvements.",
    ]
    assert "## Unreleased" not in text and "The rules." in text


def test_a_release_with_nothing_written_for_growers_or_the_controller():
    files = _files()
    files[release.WHATS_NEW] = WHATS_NEW.replace(
        WHATS_NEW[WHATS_NEW.index("## Unreleased") : WHATS_NEW.index("## 2.24.0")], ""
    )
    files[release.ADDON_CHANGELOG] = ADDON[ADDON.index("# 2.24.0") :]
    after = release.prepare(files, "9.9.9", DAY)
    assert parse(after[release.WHATS_NEW])[0]["items"] == [
        "Bug fixes and improvements."
    ]
    assert after[release.ADDON_CHANGELOG].startswith(
        "# 9.9.9\n\nPair with integration 9.9.9.\n\n# 2.24.0"
    )


def test_it_refuses_a_release_nobody_has_written_up():
    with pytest.raises(release.Refused, match="no '## \\[Unreleased\\]' section"):
        release.prepare(
            _files(**{release.CHANGELOG: CHANGELOG.replace("## [Unreleased]", "")}),
            "9.9.9",
            DAY,
        )
    # Nothing before the technical notes says what changed, for anyone.
    unsaid = CHANGELOG.replace("- **A thing.** It is better.\n\n", "")
    with pytest.raises(release.Refused, match="what this release changes"):
        release.prepare(_files(**{release.CHANGELOG: unsaid}), "9.9.9", DAY)
    # Written under the heading the changelog no longer has: the same.
    headed = CHANGELOG.replace(
        "- **A thing.** It is better.",
        "### 🌱 In plain English\n\n- **A thing.** It is better.",
    )
    with pytest.raises(release.Refused, match="what this release changes"):
        release.prepare(_files(**{release.CHANGELOG: headed}), "9.9.9", DAY)
    stray = WHATS_NEW.replace("## Unreleased\n", "## Unreleased\n\nA paragraph.\n")
    with pytest.raises(release.Refused, match="only '- ' lines"):
        release.prepare(_files(**{release.WHATS_NEW: stray}), "9.9.9", DAY)


def test_numbers_only_go_up():
    release.check_number("2.37.2", "2.37.1", False, CHANGELOG)
    for same_or_lower in ("2.37.1", "1.0.0"):
        with pytest.raises(release.Refused, match="is not newer than 2.37.1"):
            release.check_number(same_or_lower, "2.37.1", False, CHANGELOG)


def test_the_numbers_start_again_only_lower_and_never_on_a_used_number():
    release.check_number("1.0.0", "2.37.1", True, CHANGELOG)  # as 1.0.0 followed 2.37.1
    with pytest.raises(release.Refused, match="for a number below 2.37.1"):
        release.check_number("2.38.0", "2.37.1", True, CHANGELOG)
    with pytest.raises(release.Refused, match="2.24.0 was released before"):
        release.check_number("2.24.0", "2.37.1", True, CHANGELOG)


def test_starting_again_leaves_whats_new_with_the_new_numbers_only():
    after = release.prepare(_files(), "1.0.0", DAY, start_again=True)
    text = after[release.WHATS_NEW]
    # The dashboard orders releases by number: 2.24.0 would come before 1.0.0.
    assert [r["version"] for r in parse(text)] == ["1.0.0"]
    assert text.startswith("# What's new\n\nThe rules.\n\n## 1.0.0 - ")
    assert text.endswith("- Bug fixes and improvements.\n")
    # The changelogs keep everything, and a release that does not start again keeps every section.
    assert "## [2.24.0]" in after[release.CHANGELOG]
    assert "# 2.24.0" in after[release.ADDON_CHANGELOG]
    kept = release.prepare(_files(), "9.9.9", DAY)[release.WHATS_NEW]
    assert [r["version"] for r in parse(kept)] == ["9.9.9", "2.24.0"]


@pytest.mark.parametrize("version", ["2.25", "v2.25.0", "2.25.0-rc1", ""])
def test_a_version_is_three_numbers(version):
    with pytest.raises(release.Refused, match="not a version"):
        release.version_tuple(version)


def _run(number, status="completed", conclusion="success", sha="abc", attempt=1):
    return {
        "head_sha": sha,
        "run_number": number,
        "run_attempt": attempt,
        "status": status,
        "conclusion": conclusion,
        "html_url": f"https://github.com/owner/repo/actions/runs/{number}",
    }


def test_it_releases_only_a_commit_validate_has_passed():
    assert release.ci_verdict([_run(7)], "abc") is None
    assert "has not run" in release.ci_verdict([], "abc")
    assert "has not run" in release.ci_verdict([_run(7, sha="other")], "abc")
    assert "still running" in release.ci_verdict([_run(7, status="in_progress")], "abc")
    assert "failure" in release.ci_verdict([_run(7, conclusion="failure")], "abc")
    # the newest run decides: a rerun that passed, or a later push's run that failed
    assert (
        release.ci_verdict([_run(7, conclusion="failure"), _run(7, attempt=2)], "abc")
        is None
    )
    assert "failure" in release.ci_verdict(
        [_run(7), _run(8, conclusion="failure")], "abc"
    )


def test_it_releases_only_on_the_one_repository():
    """Releases are made on Chill-Division/PHASE-Control alone. A clone whose origin is still
    ChillingSilence/PHASE-Control (the first stop until December 2026) is refused, and told how to
    point origin at it."""
    assert release.slug_of("git@github.com:Me/PHASE-Control.git") == "Me/PHASE-Control"
    assert release.slug_of("https://github.com/Me/PHASE-Control") == "Me/PHASE-Control"
    with pytest.raises(release.Refused):
        release.slug_of("https://gitlab.com/Me/x.git")
    assert release.REPOSITORY == "Chill-Division/PHASE-Control"
    assert release.origin_refusal("Chill-Division/PHASE-Control") is None
    assert release.origin_refusal("chill-division/phase-control") is None
    why = release.origin_refusal("ChillingSilence/PHASE-Control")
    assert why.startswith(
        "origin is ChillingSilence/PHASE-Control, but releases are made on"
        " Chill-Division/PHASE-Control."
    )
    assert (
        "git remote set-url origin git@github.com:Chill-Division/PHASE-Control.git"
        in why
    )


@pytest.mark.parametrize(
    "argv", [["1.10.1", "--public"], ["--sync"], ["--sync", "--dry-run"]]
)
def test_the_second_step_is_gone_and_says_so(argv, capsys):
    with pytest.raises(SystemExit):
        release.main(argv)
    assert "--public and --sync are gone" in capsys.readouterr().err


# ------------------------------------------------------------------ the zip, and whole releases
def _git(*args, cwd=ROOT):
    done = subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def _names(package):
    with zipfile.ZipFile(package) as built:
        return {name for name in built.namelist() if not name.endswith("/")}


@pytest.fixture
def clone(tmp_path, monkeypatch):
    """A clone of a repository with what a release reads and the whole integration, ready to release,
    and its origin. `gh` is the only program stood in for: `published` gets what it was given, and
    what was on origin by then. With `online` False it fails, as gh does without a network.
    """
    origin, clone = tmp_path / "origin.git", tmp_path / "clone"
    _git("init", "--quiet", "--bare", "-b", "main", str(origin), cwd=tmp_path)
    _git("init", "--quiet", "-b", "main", str(clone), cwd=tmp_path)
    for name, value in (("user.name", "Test"), ("user.email", "test@example.com")):
        _git("config", name, value, cwd=clone)
    _git("remote", "add", "origin", str(origin), cwd=clone)
    notes = {
        release.CHANGELOG: CHANGELOG,
        release.ADDON_CHANGELOG: ADDON,
        release.WHATS_NEW: WHATS_NEW,
    }
    shutil.copytree(
        ROOT / release.INTEGRATION,
        clone / release.INTEGRATION,
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    for path in (*release.FILES, release.MARKETPLACE):
        (clone / path).parent.mkdir(parents=True, exist_ok=True)
        if path in notes:
            (clone / path).write_text(notes[path], encoding="utf-8", newline="\n")
        else:
            shutil.copy(ROOT / path, clone / path)
    _git("add", "--all", cwd=clone)
    _git("commit", "--quiet", "-m", "ready", cwd=clone)
    _git("push", "--quiet", "origin", "main", cwd=clone)
    made = SimpleNamespace(path=clone, origin=origin, published=[], online=True)
    real = release.run

    def run(*cmd, check=True):
        if cmd[0] != "gh":
            return real(*cmd, check=check)
        if not made.online:
            raise release.Refused("gh: no network")
        package = Path(cmd[4])
        with zipfile.ZipFile(package) as built:
            manifest = json.loads(built.read("manifest.json"))
        made.published.append(
            {
                "command": cmd,
                "zip": package.name,
                "names": _names(package),
                "version": manifest["version"],
                "notes": Path(cmd[cmd.index("--notes-file") + 1]).read_text("utf-8"),
                "on origin": _git("tag", "--list", cwd=origin),
            }
        )
        return f"https://github.com/{release.REPOSITORY}/releases/tag/{cmd[3]}"

    monkeypatch.setattr(release, "ROOT", clone)
    monkeypatch.setattr(release, "run", run)
    monkeypatch.setattr(release, "slug_of", lambda url: release.REPOSITORY)
    monkeypatch.setattr(release, "require_ci", lambda slug, sha: None)
    monkeypatch.setattr(release, "checks_pass", lambda: True)
    monkeypatch.setattr(release, "release_exists", lambda *_: bool(made.published))
    return made


def test_the_zip_is_the_integrations_folder_as_committed(clone):
    """The Marketplace unpacks the zip into custom_components/crop_steering, so that folder's files are
    at its top: inside custom_components/crop_steering they would end up in a folder of the folder.
    """
    _git("tag", "v1.2.3", cwd=clone.path)
    working = clone.path / release.MANIFEST
    committed = working.read_bytes()
    working.write_text("changed since, and not committed", encoding="utf-8")
    package = release.integration_zip("v1.2.3", clone.path.parent)
    folder = _git("ls-files", release.INTEGRATION, cwd=clone.path).splitlines()
    assert _names(package) == {
        path.removeprefix(f"{release.INTEGRATION}/") for path in folder
    }
    assert {"manifest.json", "__init__.py", "www/dashboard.html.gz"} <= _names(package)
    with zipfile.ZipFile(package) as built:
        assert built.read("manifest.json") == committed
        for path in ("__init__.py", "www/dashboard.html.gz", "brand/icon.png"):
            assert (
                built.read(path)
                == (clone.path / release.INTEGRATION / path).read_bytes()
            ), path


def test_a_release_is_published_with_the_zip_of_that_release(clone, capsys):
    release.release_here("99.0.0", dry_run=False)
    (sent,) = clone.published
    assert (
        sent["zip"]
        == json.loads((ROOT / release.MARKETPLACE).read_text("utf-8"))["filename"]
    )
    assert (
        sent["version"] == "99.0.0"
    )  # the release commit's files, not the ones before it
    assert sent["on origin"] == "v99.0.0"
    assert "**A thing.** It is better." in sent["notes"]
    command = " ".join(sent["command"])
    assert command.startswith("gh release create v99.0.0 ")
    assert f"--repo {release.REPOSITORY} --title 99.0.0 " in command
    assert command.endswith(" --latest --verify-tag")
    assert "/releases/tag/v99.0.0" in capsys.readouterr().out


def test_a_version_that_cannot_be_packed_never_reaches_origin(clone, monkeypatch):
    before = _git("rev-parse", "HEAD", cwd=clone.path)

    def broken(tag, folder):
        raise release.Refused("no zip")

    monkeypatch.setattr(release, "integration_zip", broken)
    with pytest.raises(release.Refused, match="no zip"):
        release.release_here("99.0.0", dry_run=False)
    assert clone.published == []
    assert _git("tag", "--list", cwd=clone.origin) == ""
    assert _git("rev-parse", "main", cwd=clone.origin) == before
    # and this clone is as it was, so the command can run again once it is fixed
    assert _git("rev-parse", "HEAD", cwd=clone.path) == before
    assert _git("tag", "--list", cwd=clone.path) == ""
    assert _git("status", "--porcelain", cwd=clone.path) == ""


def test_a_release_stopped_after_its_push_goes_out_with_its_zip_the_next_time(clone):
    clone.online = False
    with pytest.raises(release.Refused, match="no network"):
        release.release_here("99.0.0", dry_run=False)
    assert _git("tag", "--list", cwd=clone.origin) == "v99.0.0"
    clone.online = True
    release.release_here("99.0.0", dry_run=False)
    (sent,) = clone.published
    assert (sent["zip"], sent["version"]) == ("crop_steering.zip", "99.0.0")
    with pytest.raises(release.Refused, match="already released"):
        release.release_here("99.0.0", dry_run=False)


def test_it_says_so_when_the_marketplace_is_told_of_no_zip(clone):
    told = clone.path / release.MARKETPLACE
    told.write_text('{"name": "PHASE Control"}', encoding="utf-8")
    _git("commit", "--quiet", "--all", "-m", "no zip", cwd=clone.path)
    with pytest.raises(release.Refused, match="names no file"):
        release.integration_zip("HEAD", clone.path.parent)
