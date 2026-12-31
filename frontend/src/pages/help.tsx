import { useEffect, useRef, useState } from "react";
import { BellRing, ChevronRight, Compass, Search } from "lucide-react";
import { PageHead } from "@/components/page-head";
import { SetupGroup } from "@/components/setup-group";
import { RunningVersions } from "@/components/shell";
import { WhatsNewButton } from "@/components/whats-new";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  asCode,
  codeFromHash,
  errorCodeGroups,
  errorCodes,
  findErrorCodes,
  severityLabel,
} from "@/lib/error-codes";
import type { Controller } from "@/lib/types";
import { typeset } from "@/lib/utils";
import "./help.css";
const glossary = [
  [
    "PHASE",
    "Precision Hydration And Steering Engine. PHASE Control is this dashboard, where you work, and the settings Home Assistant keeps. PHASE Controller is the app that reads the probes and runs the pump and valves through each grow day’s four phases, P0 to P3.",
  ],
  [
    "Water per zone and per plant",
    "Zone water is the total delivered estimate for all plants. Average per plant divides that total by plant count. Substrate litres describe the combined pot capacity, not water delivered. Runtime estimates multiply dripper flow by run time and respect the controller duration limit.",
  ],
  [
    "Run comparisons",
    "Choose a day, week, month or run-to-date to compare recorded VWC and EC. Previous runs align by grow age. Saved target references show when they were captured. Backdating a run does not recreate old targets or readings removed by Recorder retention.",
  ],
  [
    "VWC",
    "Volumetric water content, the percentage of the substrate’s volume that is water. Compare recorded readings with active targets. A shot of a given size does not always raise it by the same amount.",
  ],
  [
    "Root-zone EC",
    "Pore-water EC (pwEC) in the substrate, in mS/cm. The EC targets are written in it, and the controller compares it with the Feed EC of the feed recipe in use. Map a probe’s pwEC (an estimated pwEC is fine). Bulk EC and a raw conductivity read lower, so leave EC unmapped if that is all a probe gives.",
  ],
  [
    "Dryback",
    "The controller uses the loss from the peak, relative to the peak, as (peak VWC − current VWC) ÷ peak VWC × 100. A 60% peak and 10% dryback target means 54% VWC, not 50%.",
  ],
  [
    "P0, additional dryback",
    "After lights-on, the controller waits for the additional dryback or the latest first shot, whichever comes first. Moisture under the rescue level starts the ramp at once. Meanwhile only an EC flush, or a timer shot for a zone with no moisture reading, waters it.",
  ],
  [
    "P1, ramp-up",
    "Progressive shots bring substrate moisture to the peak VWC target, subject to the maximum P1 shots, timing and safety limits. With additional runoff set, the ramp then keeps firing past the peak until that much more water has gone through.",
  ],
  [
    "P2, maintenance",
    "A maintenance shot fires whenever VWC reads below the maintenance trigger and the time between P2 shots has passed since the last shot. Maintenance shots stop once the daily water limit is spent, though the watchdog can still fire. EC stacking may move the trigger. The planning curve shows the base setpoints, not a measured prediction.",
  ],
  [
    "P3, overnight dryback",
    "Routine irrigation stops. The zone dries back to its P3 dryback target, and a rescue-sized hold shot keeps it there each time it dries past it. Hold shots stop once the daily water limit is spent. A rescue shot fires if VWC reads below the rescue level, even once the limit is spent. Each P3 shot waits at least the time between P3 shots after the last shot. There is no separate P3 EC target.",
  ],
  [
    "Steering balance",
    "0% uses the vegetative endpoint and 100% the generative endpoint. Values between blend their explicit parameters. Pot size and dripper flow convert shot fractions to delivery volume and time.",
  ],
  [
    "Planning versus history",
    "The planning curve is a schematic drawn from targets. Recorded history comes from Home Assistant Recorder. Neither an event acknowledgement nor a modelled curve proves physical delivery.",
  ],
];
/** The steering each stage of flower calls for, from the Athena Handbook's Irrigation Strategy
 * Targets (p. 40). */
const flowerSteering = [
  { stage: "Stretch", weeks: "1-4", mode: "Generative", dryback: "40-50%" },
  { stage: "Bulk", weeks: "5-7", mode: "Vegetative", dryback: "30-40%" },
  {
    stage: "Finish",
    weeks: "8-9",
    mode: "Generative",
    note: "for the dryback, with vegetative substrate EC",
    dryback: "40-50%",
  },
];
export function Help({
  controller,
  startTour,
}: {
  controller: Controller;
  /** The first-run tour, from its first stop. */
  startTour: () => void;
}) {
  return (
    <div className="page help-page">
      <div className="help-top">
        <PageHead
          title="Help"
          side={
            <div className="btn-row">
              <Button variant="outline" onClick={startTour}>
                <Compass aria-hidden="true" /> Take the tour
              </Button>
              <WhatsNewButton controller={controller} />
            </div>
          }
        >
          What every alert’s code asks for, and what the words mean.
        </PageHead>
        <ErrorCodes />
      </div>
      <section className="sec" aria-labelledby="terms-title">
        <div className="sec-head">
          <h2 id="terms-title">Terms and phases</h2>
        </div>
        <dl className="card flush glossary">
          {glossary.map(([term, definition]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{typeset(definition)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <FlowerSteering />
      <RunningVersions controller={controller} />
    </div>
  );
}

/** Which steering mode each stage of flower calls for, and its dryback (flowerSteering). */
function FlowerSteering() {
  return (
    <section className="sec flower-steering" aria-labelledby="flower-steering-title">
      <div className="sec-head">
        <h2 id="flower-steering-title">Steering mode through flower</h2>
        <p>Set each zone’s on Today’s targets, under its steering mode.</p>
      </div>
      <div className="card flush">
        <table className="data-table stack-table flower-steering-table">
          <thead>
            <tr>
              <th scope="col">Stage of flower</th>
              <th scope="col">Steering mode</th>
              <th scope="col">Dryback</th>
            </tr>
          </thead>
          <tbody>
            {flowerSteering.map((row) => (
              <tr key={row.stage}>
                <th scope="row">
                  {row.stage}
                  <small>Weeks {row.weeks}</small>
                </th>
                <td data-label="Steering mode">
                  <span>
                    <strong>{row.mode}</strong>
                    {row.note && <small>{row.note}</small>}
                  </span>
                </td>
                <td data-label="Dryback">{row.dryback}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="card-foot source">
          Source: Athena Handbook, p. 40. Dryback is the night’s fall from the day’s peak, as a
          share of the peak, the way a zone’s P3 dryback target reads. Before flower, steer
          Vegetative.
        </p>
      </div>
    </section>
  );
}

/** One code: what it is, opening to what it means and what to do. */
function Code({ entry, open }: { entry: (typeof errorCodes)[number]; open: boolean }) {
  return (
    <details className="error-code" id={entry.code.toLowerCase()} open={open || undefined}>
      <summary>
        <code>{entry.code}</code>
        <span className="error-code-title">{typeset(entry.title)}</span>
        {entry.urgent && (
          <span className="pill error-code-urgent">
            <BellRing size={13} aria-hidden="true" />
            Urgent
          </span>
        )}
        <span
          className={`pill severity-${entry.severity}`}
          data-tone={
            entry.severity === "critical"
              ? "fault"
              : entry.severity === "warning"
                ? "warn"
                : "neutral"
          }
        >
          {severityLabel[entry.severity]}
        </span>
        <ChevronRight size={16} aria-hidden="true" className="error-code-chevron" />
      </summary>
      <dl>
        <div>
          <dt>What it means</dt>
          <dd>{typeset(entry.meaning)}</dd>
        </div>
        <div>
          <dt>Watering meanwhile</dt>
          <dd>{typeset(entry.watering)}</dd>
        </div>
        <div>
          <dt>Likely causes</dt>
          <dd>
            <ul>
              {entry.causes.map((cause) => (
                <li key={cause}>{typeset(cause)}</li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt>What to do</dt>
          <dd>
            <ul>
              {entry.fixes.map((fix) => (
                <li key={fix}>{typeset(fix)}</li>
              ))}
            </ul>
          </dd>
        </div>
      </dl>
      <p className="source">
        {entry.source === "repairs"
          ? "It shows as a card under Settings, Repairs in Home Assistant."
          : "It comes as a Home Assistant notification from the controller app."}
      </p>
    </details>
  );
}

/** Every code a notification or Repairs card can end with, from docs/error-codes.json: by group until
 * something is searched for, then only what matches. */
function ErrorCodes() {
  const [query, setQuery] = useState(() => codeFromHash(window.location.hash) ?? "");
  const found = findErrorCodes(query);
  const exact = asCode(query);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    // Opened as #/help?code=CS-101, or sent there while already on this page (the app does not
    // re-render a page for a change after its "?"): show that code and bring it into view.
    const follow = () => {
      const code = codeFromHash(window.location.hash);
      if (!code) return;
      setQuery(code);
      section.current?.scrollIntoView({ block: "start" });
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  const searching = query.trim() !== "";
  return (
    <section ref={section} className="sec error-codes" aria-labelledby="error-codes-title">
      <div className="sec-head">
        <h2 id="error-codes-title">Error codes</h2>
        <p>
          Every alert ends with one, such as CS-101.{" "}
          <span data-urgent-meaning>The ones marked Urgent reach a phone set to Urgent only.</span>
        </p>
      </div>
      <div className="search-field">
        <Search size={17} aria-hidden="true" />
        <Input
          aria-label="Search error codes"
          placeholder="A code or a word, such as 101 or probe"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {found.length === 0 ? (
        <p className="card error-codes-empty">
          No code matches “{query.trim()}”. They run from {errorCodes[0].code} to{" "}
          {errorCodes[errorCodes.length - 1].code}.
        </p>
      ) : searching ? (
        <div className="card flush">
          {found.map((entry) => (
            <Code
              key={`${entry.code}-${exact === entry.code}`}
              entry={entry}
              open={exact === entry.code}
            />
          ))}
        </div>
      ) : (
        <div className="card flush">
          {errorCodeGroups.map((group) => {
            const codes = found.filter((entry) => entry.code.startsWith(group.prefix));
            return (
              codes.length > 0 && (
                <SetupGroup
                  key={group.prefix}
                  id={group.prefix}
                  name={group.name}
                  says={typeset(group.detail)}
                  pill={
                    <span className="pill">
                      {group.prefix}xx, {codes.length}
                    </span>
                  }
                >
                  <div className="error-code-list">
                    {codes.map((entry) => (
                      <Code key={entry.code} entry={entry} open={false} />
                    ))}
                  </div>
                </SetupGroup>
              )
            );
          })}
        </div>
      )}
    </section>
  );
}
