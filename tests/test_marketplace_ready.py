"""This repository stays eligible for the Marketplace's catalog, which lists PHASE Control.

The catalog (hacs/default) keeps a repository only while the Marketplace's validation action
(hacs/action) passes with no ignores, the integration has brand images (its own `brand/icon.png` is
enough), the manifest carries what the catalog reads, and `hacs.json` names it
(https://contributors.home-assistant.io/marketplace/guides/catalog/). Those three names are the
Marketplace's own. The action itself runs in CI; this catches a change that would quietly make it
need an ignore again.
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
INTEGRATION = ROOT / "custom_components" / "crop_steering"


def _validation_steps():
    for workflow in (ROOT / ".github" / "workflows").glob("*.yml"):
        document = yaml.safe_load(workflow.read_text(encoding="utf-8"))
        for job in (document.get("jobs") or {}).values():
            for step in job.get("steps") or []:
                if str(step.get("uses", "")).startswith("hacs/action"):
                    yield workflow.name, step


def test_the_validation_action_runs_and_ignores_nothing():
    steps = list(_validation_steps())
    assert steps, "no workflow runs hacs/action"
    for name, step in steps:
        options = step.get("with") or {}
        assert options.get("category") == "integration", name
        assert not options.get("ignore"), f"{name} ignores {options.get('ignore')!r}"


def test_the_integration_carries_its_own_brand_images():
    brand = INTEGRATION / "brand"
    for image in ("icon.png", "logo.png"):
        data = (brand / image).read_bytes()
        assert data[:8] == b"\x89PNG\r\n\x1a\n", image


def test_the_manifest_has_every_key_the_catalog_reads():
    manifest = json.loads((INTEGRATION / "manifest.json").read_text(encoding="utf-8"))
    for key in (
        "domain",
        "name",
        "version",
        "documentation",
        "issue_tracker",
        "codeowners",
    ):
        assert manifest.get(key), key
    assert manifest["domain"] == INTEGRATION.name


def test_the_manifest_says_what_the_integration_is_for():
    # Integration categories came with Home Assistant 2026.11; the catalog publishes them and the
    # Marketplace browses by them. Without the key the validation action warns, and it fails on a category
    # it does not know. Garden & plants is "Irrigation, lawn mowers, plant sensors, hydroponics and
    # greenhouses" (https://contributors.home-assistant.io/core/integrations/categories/).
    manifest = json.loads((INTEGRATION / "manifest.json").read_text(encoding="utf-8"))
    assert manifest.get("categories") == ["garden_plants"]


def test_it_installs_from_the_zip_on_the_release():
    """Without `zip_release` every install and update downloads the whole repository. The zip is made
    by scripts/release.py, which tests/test_release.py covers."""
    package = json.loads((ROOT / "hacs.json").read_text(encoding="utf-8"))
    assert package.get("zip_release") is True
    assert package.get("filename", "").endswith(".zip")  # it unpacks nothing else
    # A branch has no release to take a zip from, so `main` is not offered as a version
    assert package.get("hide_default_branch") is True


def test_it_names_the_integration():
    package = json.loads((ROOT / "hacs.json").read_text(encoding="utf-8"))
    assert package.get("name")
    assert "country" not in package  # not limited to any country
