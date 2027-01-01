# Releasing

This software opens valves and runs pumps on unattended crops, so a release is one deliberate
command, made only from what is merged and green:

```bash
python scripts/release.py 2.26.0
```

## One repository

Everything happens on `Chill-Division/PHASE-Control`, and every box installs from it. Every pull
request is merged into its `main` ([CONTRIBUTING.md](../CONTRIBUTING.md)), releases are made from
it, and a release reaches every box at once.

Until December 2026 there were two. Pull requests and releases went to
`ChillingSilence/PHASE-Control` first, where the maintainer's rooms tried each release, and
`release.py <version> --public` then took the same commit here. 1.10.0 was the last release made
that way, and both repositories' `main` were the same commit when that second step went.
`ChillingSilence/PHASE-Control` takes nothing now, and a box installed from it moves here once
([INSTALL.md](INSTALL.md)).

## How an update reaches a box

| Half | Delivered by | What offers an update |
| --- | --- | --- |
| Integration (`custom_components/`) | The Marketplace (HACS before Home Assistant 2026.11), from the zip attached to the release | A **GitHub release** on the repository the box added. |
| Controller (`addons/f2_control/`) | Supervisor's app store | A new `version:` in `addons/f2_control/config.yaml` on the branch the box tracks. `config.yaml` has no `image:`, so Supervisor builds the controller on the box from that branch. |

What follows from that (checked against the source of the Supervisor and the Marketplace):

- **The Marketplace installs `crop_steering.zip`, attached to the release** (`zip_release` and
  `filename` in `hacs.json`). It unpacks the zip into the integration's folder, so the integration's
  files are at its top. A release without the zip is offered to every box and installs on none (the
  box keeps the version it had), so releases are made by `scripts/release.py` alone, never on
  GitHub's own page. Each version installs the way its own `hacs.json` says, so 2.0.1 and older still
  come from GitHub's archive of the whole repository, and going back to one works.
- **The Marketplace shows GitHub's download count for the newest release's zip.** It goes up with
  installs and updates since that release, but only roughly. GitHub adds a download about 11 minutes
  later, and leaves some out (in a test, three of five had shown after half an hour).
- **A box follows the branch it was installed from, for life.** A plain repository address means
  `main`. Never rename or delete `main`.
- **The repository address is the controller's identity.** The same controller installed from
  another repository is a different app with an empty `/data`: phase, counters, water history and
  learned peaks start again. Moving a box is a migration ([INSTALL.md](INSTALL.md)), not an edit.
- **Both repositories were called `HA-Irrigation-Strategy` until October 2026**, then for a day
  `PHASE-Steering`, and are now `PHASE-Control`, with the app. GitHub sends the old addresses on to
  the new ones, for git, HACS and the web, so a box added under an old one keeps it and keeps
  updating. From this repository its controller is `f50c47e4_f2_control` under
  `HA-Irrigation-Strategy`, `f99c52b1_f2_control` under `PHASE-Steering` and `4cddaccb_f2_control`
  under `PHASE-Control`. Never create a repository under an old name: it would take the address
  from every such box.
- **Between releases, `main` also carries what was merged since the last one.** Only a release
  changes the number, so no box is offered anything new before then. But a controller built in
  the meantime (a fresh install, a Rebuild, or an update to the last release taken late) builds
  `main` as it is then, under the last released number. So merge close to releasing.

How soon a box sees a new integration release depends on how it added this repository. Added from
a link, as a custom repository, its Marketplace looks for releases every 48 hours, and only while
a GitHub account is connected to it. Once the catalog (hacs/default) lists the repository, the
catalog takes a release up within 4 hours and the Marketplace reads the catalog every 6 hours,
with no GitHub account needed.

## Writing the notes

Every pull request writes its own notes, so a release has nothing left to write. Under the
**Unreleased** heading at the top of each file (add the heading if it is not there):

- `CHANGELOG.md`, `## [Unreleased]`: first its lines on what changes for the person running a room,
  and why, under no heading of their own; then its lines under **🔧 Technical notes** (entities,
  code, upgrade). A short paragraph above them may say what the release was checked by.
- `addons/f2_control/CHANGELOG.md`, `# Unreleased`: what changed in the controller or in the
  dashboard it serves. Leave it out when neither did.
- `custom_components/crop_steering/WHATS_NEW.md`, `## Unreleased`: one line a grower would notice,
  in their words, or nothing. The dashboard's What's new window shows these once after an update;
  the rules are at the top of that file. At most five lines per release; small things are one last
  line, `- Bug fixes and improvements.`

No pull request changes a version number. The release command is the only thing that does.

## Releasing

When the changes for a release are merged into `main` and Validate has passed on the last merge:

```bash
git checkout main && git pull --ff-only
python scripts/release.py 2.26.0 --dry-run   # the files it changes, and the release notes
python scripts/release.py 2.26.0
```

The release command refuses unless `origin` is this repository, `main` is checked out, clean, the same as `origin/main` and
green in Validate, the number is new and higher, and `CHANGELOG.md` has its Unreleased notes. Then
it:

1. dates the three Unreleased sections as `2.26.0` and today (with nothing written for the
   controller, its entry only names the pair; with nothing for growers, What's new says
   "Bug fixes and improvements.");
2. sets `2.26.0` in `manifest.json`, `const.py`, the controller's `config.yaml` and the README badge;
3. runs the version and notes tests on the result (it needs pytest);
4. commits `release: 2.26.0`, tags `v2.26.0`, packs the integration from that commit into the zip
   the Marketplace installs, and pushes the commit and the tag.
5. publishes the GitHub release with the zip, its notes the changelog entry up to its technical
   notes, linking to those at the tag. It stays a draft until the zip is uploaded.

Every box is then offered the pair: the Marketplace (or HACS) offers the integration and Supervisor
the controller. Update your own rooms first, confirm the versions and a current controller
heartbeat, and watch a grow-day. If the push went through but publishing the release did
not (a network error, an expired login), run the same command again: it publishes the release for
the tag and stops.

A version that goes wrong is never replaced. Fix it, merge the fix, and release the next number.
**A version number is never reused for different code**, apart from the 2.x numbers 1.0.0 started
again from (Versions, below).

## Versions

- The integration and the controller carry **one number** and are released together, even when one
  of them did not change. `tests/test_version_consistency.py` keeps `manifest.json`, `const.py`, the
  controller's `config.yaml`, the README badge and both changelogs on it.
- Numbers only go up. A patch number for fixes, the minor number for anything new.
- Once, they started again: 1.0.0, the first release for everyone, followed 2.37.1
  (`release.py 1.0.0 --start-again`). The releases and tags numbered before it were deleted and
  both changelogs start at 1.0.0, so 2.x numbers can be used again. `--start-again` refuses a
  number that is not lower, or that the changelog already has. It leaves What's new with only the
  releases numbered up to the new one, since the dashboard orders them by number. HACS offers a
  box no number lower than the one it has, so a box on 2.37 gets 1.0.0 by Redownload in HACS; the
  Supervisor offers the controller app at any new number.
- Once, a number was released twice: 1.0.3 went out with only the repository's new links, was
  withdrawn the same day (its tags and GitHub releases deleted, `release: 1.0.3` reverted on
  `main`), and was released again with the PHASE Control name. A box that took the first 1.0.3 is
  offered nothing for the second, as both say 1.0.3: Redownload in HACS and Rebuild the app get it.

## Rolling back a room

- **Integration:** HACS, the repository, *Redownload*, choose the previous version, restart Home
  Assistant.
- **Controller:** restore the app's backup taken before the update. A backup of a locally built
  app holds its image beside `/data`, so the code and the state go back together; confirm yours
  does before you rely on it. Take one before every update.
- No branch is ever moved backwards. The fix is the next release.
