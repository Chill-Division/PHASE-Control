# Testing

This repo ships an automated test suite plus a manual checklist for the live system. CI
runs the automated suite on every push to `main` and on every pull request
(`.github/workflows/ci-validate.yml`); you can run the same thing locally before pushing.

## Prerequisites

- **Python 3.11+**
- One-off: `pip install ruff==0.5.5 black==24.4.2 yamllint==1.35.1 pytest requests pyyaml`
- **Node.js 24** for the dashboard; `npm ci --prefix frontend` installs the pinned dependencies.

The integration and pure engine have no third-party runtime dependencies. Controller tests use a fake HA transport; no test needs production credentials or live hardware.

## How to run

From the repo root:

```bash
bash tests/run_ci.sh
```

That runs the backend checks: lint, format, YAML, vendored engine identity, repository hygiene and all three Python suites. Run the pieces individually
if you prefer:

```bash
# Pure decision engine — the active control core
PYTHONPATH=crop-steering-engine/src python -m pytest crop-steering-engine/tests -q

# Integration helpers + add-on state migration + version consistency
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest tests/ -q

# Real add-on controller with fake HA and deterministic clocks
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python -m pytest addons/f2_control/tests -q
```

## The real-Home-Assistant tier (`tests_ha/`)

The three suites above are fast because they never load Home Assistant: `tests/` drives the
integration against hand-written stubs in which voluptuous, the selectors and the config-flow
base class are no-ops. That has a cost. The stubs cannot see a schema Home Assistant rejects, a
Home Assistant API that does not exist in an older version, or an entity id Home Assistant
assigns, and each of those has shipped: a wizard that discarded every answer on its last screen,
entities registered as `sensor.engine_config` that the controller never looks for, and a sidebar
panel that raised `AttributeError` on every Home Assistant older than 2026.5 (the stub test
assigned the missing function onto its own stub).

`tests_ha/` loads the integration in an actual Home Assistant core: real config entries, entity
registry, restore state, schema validation and serialisation. A pytest plugin brings that Home
Assistant: [pytest-homeassistant-custom-component](https://github.com/MatthewFlamm/pytest-homeassistant-custom-component)
up to Home Assistant 2026.10, and from 2026.11 Home Assistant's own
[pytest-homeassistant](https://github.com/home-assistant/core/tree/dev/packages/pytest-homeassistant).
The tests take Home Assistant's helpers (`MockConfigEntry`, `async_fire_time_changed` and the rest)
from `tests_ha/ha_testing.py`, which imports them from whichever of the two is installed. Never
install both in one virtualenv: they bring the same fixtures.

```bash
# Python 3.14.2+ (Home Assistant 2026.9 needs it). A separate virtualenv keeps the lean
# prerequisites above lean.
pip install -r requirements-test-ha.txt
python -m pytest tests_ha -q          # NOT with PYTEST_DISABLE_PLUGIN_AUTOLOAD

# The newest Home Assistant, in a virtualenv of its own:
pip install pytest-homeassistant==2026.11.0 habluetooth==9.0.0
python -m pytest tests_ha -q
```

`tests_ha/pytest.ini` turns respx's pytest plugin off (`-p no:respx`). From 2026.11 Home Assistant
puts `httpx2` in place of `httpx` as it is imported, and refuses when `httpx` is already loaded,
which that plugin does first. respx itself still works.

`bash tests/run_ci.sh` runs it too when the package is installed (set `HA_PYTHON` to point at a
separate virtualenv). When it is not, the run ends `PARTIAL: real Home Assistant tier skipped` and
exits non-zero, even if every other check passed; `bash tests/run_ci.sh --allow-skip` accepts that
partial run and exits zero, but still says PARTIAL rather than ALL CHECKS PASSED. CI always runs it.

| File | Scenario |
| --- | --- |
| `test_real_flow.py` | **Fresh install.** The wizard through the real flow manager for a one-switch room; the registered id of every entity; an existing registry keeps its ids. |
| `test_setup_entry.py` | **The entry itself.** It loads on a Home Assistant without `frontend.async_panel_exists`; the dashboard's old address still opens it, and a grower's own dashboard at its new one keeps it; the wizard's lights hours reach the entities, and a new room's sizing starts at the settings' defaults. |
| `test_install_to_controller.py` | **Fresh install, both layers.** That install is handed to the *real add-on controller*, which must find the room from the descriptor alone, adopt it, and fire a shot sized from Rooms & hardware and scheduled from the wizard's lights hours. The only tests that cross the integration / controller seam. |
| `test_upgrade_in_place.py` | **In-place upgrade with seeded data.** Starts the new code on top of a snapshot of an old install. Nothing tuned may move, no entity may change id, and the controller must carry on with the kill switch ON and no disarm cycle. |
| `test_configure.py` | **Configure.** It asks only valves, probes, plumbing and lights hours and points to the dashboard for the rest; a save keeps each zone's name, plants and sizing from Rooms & hardware, and an upgraded room's untouched save moves nothing; a mapping can be removed; an untouched save keeps every mapping. |

**Seeded fixtures** live in `tests_ha/fixtures/`. Each is a room *as an old version actually wrote
it*, with an `_about` note saying which era it models: its config entry, the states of its
devices, and the values its operator had tuned (with the attributes that version stored beside
them). To cover another kind of old install, add a snapshot there rather than hand-building one
in a test. `entry_2_17_wizard.json` is a pumped two-zone room from the 2.17 wizard;
`entry_env_era.json` is from the env-file era (legacy front/back probe pairs, no setup revision,
a probe with no unit, bookkeeping keys in `entry.options`).

**Only the web server is stood in for.** The manifest depends on `frontend` and `http` for the
sidebar panel; `conftest.py` marks both as set up and gives `hass.http` a mock, and the panel
registration then runs against the real frontend module. It used to be replaced with a no-op,
which is how the pre-2026.5 `AttributeError` got past this tier. Do not stub out more than the
thing a test genuinely cannot have. A test about the web server itself is marked `web_server` and
gets the real one: `test_refusal_reasons.py` calls the room services over Home Assistant's
websocket, as the dashboard does, and reads the refusal the page shows.

`tests_ha/` is a separate directory on purpose: `tests/conftest.py` registers fake
`homeassistant` modules, which would shadow the real package.

### Which Home Assistant

CI runs this tier once for each Home Assistant the repository vouches for: a matrix in the Real
Home Assistant job of `.github/workflows/ci-validate.yml`. Each leg pins the plugin release that
brings exactly one Home Assistant, then fails unless `homeassistant.const.__version__` is that
version, so an install that quietly resolves to something else cannot pass.

| Leg (check name) | Python | Plugin release | Home Assistant | What it proves |
| --- | --- | --- | --- | --- |
| Production: `Real Home Assistant (setup wizard and entity ids)` | 3.14 | pytest-homeassistant-custom-component 0.13.366, from `requirements-test-ha.txt` | 2026.9.3 | What production runs. Branch protection may require this check on `main`. |
| Oldest supported: the same name followed by ` - oldest supported Home Assistant` | 3.14 | pytest-homeassistant-custom-component 0.13.329 | 2026.5.0 | The minimum in `hacs.json`, the controller app's `config.yaml`, the README badge and [INSTALL.md](INSTALL.md). |
| Newest: the same name followed by ` - newest Home Assistant` | 3.14 | pytest-homeassistant 2026.11.0 | 2026.11.0 | What everyone who installs from the Marketplace runs: it came with Home Assistant 2026.11. |

The Python requirement follows Home Assistant: 2026.9 needs Python 3.14.2 or newer, and no plugin
release for 2026.3 or later installs on an older Python, so every leg runs 3.14. Before the matrix the
job ran Python 3.13 with the plugin unpinned, so pip settled, without a word, on the newest release
that still installed there, and CI tested Home Assistant 2026.2.3 while production ran 2026.9.

Every leg also installs habluetooth 9.0.0. Both plugins patch `habluetooth.util.recover_adapter`
before every test, and habluetooth 10.0.0 (December 2026) no longer has it there, so with it every
test fails at setup. Nothing caps habluetooth (home-assistant-bluetooth asks for 4.0 or newer), so
from 21 December 2026 pip took 10 on all three legs. Take the pin out once no leg's plugin patches
it.

Moving a leg:

- **Production.** Pin the plugin release whose `homeassistant==` requirement is the new version (its
  PyPI page lists it) in `requirements-test-ha.txt`, and set the leg's `homeassistant` to match
  (and `python`, if the new Home Assistant needs a newer one). Keep that leg's name exactly as it
  is: branch protection looks for it by name.
- **Oldest supported.** That version is a promise to users. The Marketplace reads the one in `hacs.json` as
  the integration's minimum, and the Supervisor reads `homeassistant:` in the controller app's
  `config.yaml` as the app's, on install and on every update. Change the leg, both of those, the
  README badge and `INSTALL.md` together; `tests/test_requirements_stated.py` fails when one is
  left behind. Nothing older than 2026.5.0 is supported: the sidebar panel calls
  `frontend.async_panel_exists`, which Home Assistant added in 2026.5.0. The minimum was once
  2024.10.0, which took a Python 3.12 leg and pins on `josepy` and `pycares`; none are needed
  from 2026.5.0.
- **Newest.** Set the leg's `homeassistant` and its `pytest-homeassistant==` pin to the same new
  version: that package is numbered like Home Assistant. pytest-homeassistant-custom-component has
  no release past 2026.10.4, and its releases do not load on 2026.11, so every leg from 2026.11 on
  uses pytest-homeassistant. Once the oldest supported Home Assistant is 2026.11 or later, every
  leg can, and `tests_ha/ha_testing.py` can go.

### hassfest, without Docker

hassfest runs in CI as a container action. It is an ordinary Python module in the core
repository, so it can be run locally against the Home Assistant already installed for `tests_ha`:

```bash
git clone --depth 1 --filter=blob:none --sparse -b 2026.9.3 https://github.com/home-assistant/core ha-core
git -C ha-core sparse-checkout set script          # about 5 MB; match the tag to your installed HA
cd ha-core && python -m script.hassfest --action validate \
    --integration-path ../custom_components/crop_steering      # needs `ruff` on PATH
```

The translation rules most easily broken by a new form field or message are also pinned, with
hassfest's own patterns, in `tests/test_translations.py`, where a failure takes seconds: keys
(including a dropdown's option *values*) must be lowercase slugs; no placeholder inside single
quotes, because ICU MessageFormat treats `'{unit}'` as an escape and shows the literal text; and
a tooltip needs a label.

### Hermetic controller state

The controller persists to `/data/state.json`. Its constructor reads that file, and on adopting
a setup writes it, before a test can redirect it. GitHub runners have no `/data`; a devcontainer
or the add-on's own container does, and there the suites used to write a real file and leak it
into the next test. All three conftests now set `F2_STATE_PATH` per test. Unset, as on every
live install, the path is `/data/state.json`.

## Dashboard checks

From the repository root:

```sh
npm ci --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
# One-time browser installation (Windows scripts can also use installed Chrome):
cd frontend
npx playwright install chromium
cd ..
node frontend/scripts/verify-dashboard.mjs
node frontend/scripts/verify-live.mjs
node frontend/scripts/verify-workspace.mjs
node frontend/scripts/verify-steering-visuals.mjs
node frontend/scripts/verify-recipe-library.mjs
node frontend/scripts/verify-tank-status.mjs
node frontend/scripts/verify-ha-shell.mjs
```

The browser scripts start loopback servers. Demo workflows reject API/external traffic; mocked-HA workflows intercept all API calls. The checks cover every page, desktop/mobile navigation, accessibility, drafts, partial failures, readback, room identity, stale probes, and the entry page keeping room, demo and route. JSON results, and a screenshot of any page a check failed on, are written to `output/playwright/`. This frontend job also runs in GitHub CI.

They find things by what a person sees (a button's name, a heading, a dialog), and `frontend/scripts/shell.mjs` has the moves they share: picking a room, opening a page, saving. The demo's day follows the clock, so `verify-dashboard.mjs` starts each check at 12:30 of it, on a fresh demo. `AT` starts them at another hour, and `ONLY` runs the checks whose names match, which is the quick way to work on one page:

```sh
ONLY='^feed:' node frontend/scripts/verify-dashboard.mjs
AT=22:45 ONLY='^overview:|^zone:' node frontend/scripts/verify-dashboard.mjs
```

The pictures in the README and the docs come from `frontend/scripts/screenshots.mjs`, not from the checks ([SCREENSHOTS.md](SCREENSHOTS.md#taking-them-again)). The Python packaging tests verify that the HA and add-on artifacts match, and that each folder holds only the dashboard and its entry page.

The workspace suite also covers day/week scheduling, reactive VWC/EC previews, profile editing, setup lifecycle, strict response-bearing service contracts, invalid/expired snapshots and draft preservation. Integration tests use a minimal HA fixture, not a running HA instance. The Marketplace's check and hassfest run in CI, not in the local browser harness, and so does the controller app's image.

`scripts/try_app_image.py IMAGE` runs a built image the way the Supervisor does, against a stand-in Home Assistant: it starts, serves the dashboard, and is stopped and then killed in the middle of a shot, after which the valve and the pump must be off. CI does this on an amd64 and an aarch64 machine, after running the controller's tests on the image's own Python. Locally it needs Docker.

## What it tests

### 1. Pure decision core: `crop-steering-engine/tests/`
The `decide()` function with no HA and no I/O: phase transitions (P0→P1→P2→P3), the
anti-lockout high-EC flush, the P3 dryback hold and rescue, the watchdog and the daily water
budget, a held plan, EC steering, and `validate_params()` clamping. This is the bug class that
has actually bitten the grow, testable offline.

### 2. Integration calculation helpers: `tests/test_calculations.py`
The pure helpers in `custom_components/crop_steering/calculations.py` (no hardware needed;
input_boolean/number simulate pumps/sensors).

### 3. In-place upgrade / state migration: `tests/test_state_migration.py`
**Why it matters:** the add-on persists per-zone runtime state to `/data/state.json` and is
live-installed on many boxes. A version bump must load an **older** state file transparently.
These tests lock that contract: a missing file, corrupt JSON, missing keys, an unknown
legacy key, a bad timestamp, and a zone absent from the file must all be tolerated: new
fields fall back to fresh defaults, never an error, never a wipe. Plus a save→load
round-trip.

### 4. Version consistency: `tests/test_version_consistency.py`
The integration and the controller carry one version number. It must match across
`manifest.json`, the latest released `CHANGELOG.md` heading, the README badge, the controller
app's `config.yaml` and the app's own changelog, so a release can't ship a stale number.

### 5. Lint / format / YAML: ruff, black (scoped to `custom_components/` + `tests/`), yamllint
Plus, on GitHub only: **hassfest** and the **Marketplace's own check** of the integration.

### 6. Controller safety regressions: `addons/f2_control/tests/test_safety_regressions.py`

Deterministic fake clocks and HA responses reproduce request-latency overruns, blind fallback/copy budget bypass, failed hardware closure and error cleanup, persisted shared-hardware holds, explicit recovery, and temporarily absent room descriptors. Tests verify preserved state/counters across restart and rediscovery.

New flow accounting regressions cover runtime caps, integer truncation, minimum durations, partial aborts and sizing edits during delivery. Existing totals are retained.

### 7. Frontend adapter and lifecycle: `frontend/src/lib/*.test.ts`

Room isolation and canonical identity, sensor freshness, supported entity/parameter validation, finite bounds and steps, write readback, partial batches, request deadlines, stale response cancellation, explicit demo isolation, and recorded history routing.

Run comparison tests cover room-scoped persistent metadata, revision conflicts, immutable captured references, Recorder retention gaps, cancellation, grow-age alignment and daylight-saving boundaries. The compiled visual suite verifies P3 line movement, saved/draft isolation, invalid-edit blocking, explicit zone/per-plant water and comparison workflows.

Run `node frontend/scripts/verify-recipe-library.mjs` after building to check named library saves on HTTP-style crypto capabilities, export/import, current-date preservation, explicit dirty-draft replacement, room isolation, removal confirmation, corruption recovery export and desktop/mobile accessibility. This suite also runs in CI.

## Manual verification checklist (live Home Assistant)

The automated suite can't drive real hardware. Before trusting a change on the grow:

- [ ] **Dry run.** With the room's watering switched **off** (its *Engine Enabled* switch, or
      `input_boolean.f2_control_enabled` on a room from before the setup wizard), start the
      add-on and watch a photoperiod in the log: it decides but **no valve opens**.
- [ ] **Shot length is real.** Verify a fired shot's duration from the live pump history
      (`switch.<pump>` `/api/history/period`), not from "deployed": a file copy proves
      nothing about the running container.
- [ ] **State persists.** Confirm `/data/state.json` survives an add-on **restart** (phase
      and daily counters carry over).
- [ ] **Upgrade in place.** After a version **Update / Rebuild**, the engine resumes from the
      existing `state.json` with no re-setup and no wiped counters.
- [ ] **Holds are deliberate.** A refill in progress, the reservoir at its minimum, a hold
      entity that reads on or a zone's spent daily water holds watering and says why: that is
      correct behavior, not a bug.

## Tests are not a release

A green build says the code does what its tests expect. It says nothing about a pump on a
smart plug at 3 am. What has to happen between a green build and everyone's rooms - a release
run on the maintainer's own rooms first, then the same commit made public, and rollback - is in
[RELEASING.md](RELEASING.md). How a change gets in to begin with - one change, one branch, one
pull request - is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## A change isn't done until

The relevant automated tests pass **and** any change to persisted state, add-on options, or
integration entities has a test proving an **older install still loads** (see §4). New
behavior gets a new test. See `CLAUDE.md` → *Compatibility & data* for the rules these tests
enforce.
