/** Cards for Home Assistant's own dashboards (Settings → Cards): Markdown cards, so nothing needs
 * installing, whose templates read what the controller publishes for them (the next event, what needs
 * someone, the reservoir's refill: addons/f2_control/f2_control/cards.py) beside the zones' own sensors.
 *
 * They are like PISTIL's, in PHASE Control's colours, and go straight into Home Assistant. A
 * Markdown card can't tell which theme it is shown in, so the PHASE look comes in one for
 * a dark dashboard and one for a light one, as PISTIL's rose does. Home Assistant's own look takes the
 * theme's colours. Home Assistant renders the templates (tests_ha/test_cards.py renders these). */

export type CardKind = "next" | "refill" | "glance" | "needs" | "water";
export type CardLook = "plain" | "dark" | "light";
export interface CardRoom {
  name: string;
  /** The room's entity prefix ("" for the first room, "room_b_"), as its entity ids carry it. */
  prefix: string;
}

export const CARD_KINDS: { id: CardKind; label: string; about: string }[] = [
  {
    id: "next",
    label: "Next up",
    about:
      "Each room’s next event, a shot or a phase change, whichever comes first, and when. A predicted time is marked ≈.",
  },
  {
    id: "refill",
    label: "Reservoir refills",
    about:
      "When each reservoir gets down to its minimum, from how fast its level went down in the last day. One the controller refills by itself shows when it will.",
  },
  {
    id: "glance",
    label: "Room at a glance",
    about:
      "Each zone’s phase, VWC, EC and water today, then the room’s next event and what needs you.",
  },
  {
    id: "needs",
    label: "Needs you",
    about:
      "Anything that needs someone, the most urgent first, in every room you pick. It says so when the controller stops reporting.",
  },
  {
    id: "water",
    label: "Today’s water",
    about: "The water each room has had this grow-day, and in how many shots.",
  },
];

export const CARD_LOOKS: { id: CardLook; label: string }[] = [
  { id: "light", label: "PHASE Control, light" },
  { id: "dark", label: "PHASE Control, dark" },
  { id: "plain", label: "Home Assistant’s own" },
];

/** PHASE Control's blue (the brand guide's Dark and Light), then the guide's chart colours for the
 * phases, which must be told apart by their dots, and its support colours for the notices. On a dark
 * dashboard what is good turns white, as it does in this one. */
const COLOURS = {
  dark: {
    accent: "#03A9F4",
    P0: "#D9773A",
    P1: "#5B8FD6",
    P2: "#4FA873",
    P3: "#A874E4",
    critical: "#F4978E",
    warning: "#D9773A",
    info: "#B9B9B4",
    ok: "#FFFFFF",
  },
  light: {
    accent: "#007EAE",
    P0: "#C05600",
    P1: "#3B6FB6",
    P2: "#2F7D4F",
    P3: "#9E3B84",
    critical: "#B42318",
    warning: "#B4541A",
    info: "#64645F",
    ok: "#2F6B45",
  },
} as const;
type Colours = (typeof COLOURS)[keyof typeof COLOURS];

const TITLES: Record<CardKind, { title: string; icon: string }> = {
  next: { title: "Next up", icon: "mdi:calendar-clock" },
  refill: { title: "Reservoir refills", icon: "mdi:water-alert" },
  glance: { title: "", icon: "mdi:sprout" },
  needs: { title: "Needs you", icon: "mdi:alert-circle-outline" },
  water: { title: "Today's water", icon: "mdi:water" },
};

/** Whether this browser tells the time on a 12-hour clock ("1:20 pm"), as the card should. */
export function browserHour12(): boolean {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;
}

const jinjaString = (text: string) => JSON.stringify(text.replace(/[<>{}%#]/g, ""));

/** The entity ids a card reads, for the page to list under it. */
export function cardSensors(kind: CardKind, rooms: CardRoom[]): string[] {
  const own: Record<CardKind, string[]> = {
    next: ["next_event", "controller_heartbeat"],
    refill: ["refill_needed_by"],
    glance: ["engine_config", "next_event", "needs_you", "controller_heartbeat"],
    needs: ["needs_you", "controller_heartbeat"],
    water: ["engine_config"],
  };
  return rooms.flatMap((room) =>
    own[kind].map((key) => `sensor.crop_steering_${room.prefix}${key}`),
  );
}

// ---------------------------------------------------------------- the templates' building blocks
/** A clock time: "1:20 pm", or "13:20" on a 24-hour clock. */
const clockMacro = (hour12: boolean) =>
  hour12
    ? `{%- macro clock(t) -%}{{ t.strftime('%I:%M %p') | lower | regex_replace('^0', '') }}{%- endmacro %}`
    : `{%- macro clock(t) -%}{{ t.strftime('%H:%M') }}{%- endmacro %}`;
/** "", "tomorrow, " or "Thu, " before a time that isn't today. */
const DAY = `{%- macro day(t) -%}
{%- set d = (t.date() - now().date()).days -%}
{{ '' if d < 1 else 'tomorrow, ' if d == 1 else t.strftime('%a') ~ ', ' }}
{%- endmacro %}`;
/** "now", "in 7 min", "in about 2 h 55 min" (the Overview's Coming up). */
const UNTIL = `{%- macro until(t, about) -%}
{%- set m = ((as_timestamp(t) - as_timestamp(now())) / 60) | round | int -%}
{{ 'now' if m <= 0 else 'in ' ~ ('about ' if about else '') ~ (m ~ ' min' if m < 60 else (m // 60) ~ ' h' ~ ('' if m % 60 == 0 else ' ' ~ (m % 60) ~ ' min')) }}
{%- endmacro %}`;
/** How long ago: "4 min", "3 h", "2 d" (the dashboard's ageText). */
const AGO = `{%- macro ago(t) -%}
{%- set m = ((now() - t).total_seconds() / 60) | int -%}
{{ '<1 min' if m < 1 else m ~ ' min' if m < 120 else (m // 60) ~ ' h' if m < 2880 else (m // 1440) ~ ' d' }}
{%- endmacro %}`;
/** Why a room's report can't be trusted: its controller stopped, or not reporting for 10 minutes (the
 * integration's limit); "" while it reports. */
const DOWN = `{%- macro down(r) -%}
{%- set b = states.sensor['crop_steering_' ~ r.px ~ 'controller_heartbeat'] -%}
{%- if b is none or b.state in ('unknown', 'unavailable') -%}Controller not running
{%- elif b.state == 'stopped' -%}Controller stopped
{%- elif (now() - b.last_updated).total_seconds() > 600 -%}Controller not running, last report {{ ago(b.last_updated) }} ago
{%- endif -%}
{%- endmacro %}`;
/** A reading to one decimal with its unit, or "-" when there's none. */
const NUM = `{%- macro num(v, unit) -%}
{{ (v | float | round(1)) ~ unit if is_number(v) else '-' }}
{%- endmacro %}`;
/** A refill's time as the Reservoir card says it (refillByWords): "today, around 4:00 pm",
 * "Thu, around 9:00 am", "Mon 3 Nov". */
const AROUND = `{%- macro around(t) -%}
{%- set h = as_local(as_datetime(((as_timestamp(t) / 3600) | round) * 3600)) -%}
{%- set d = (h.date() - now().date()).days -%}
{%- if d < 1 -%}{{ 'now' if as_timestamp(t) - as_timestamp(now()) < 3600 else 'today, around ' ~ clock(h) }}
{%- elif d == 1 -%}tomorrow, around {{ clock(h) }}
{%- elif d < 7 -%}{{ h.strftime('%a') }}, around {{ clock(h) }}
{%- else -%}{{ h.strftime('%a') }} {{ h.day }} {{ h.strftime('%b') }}
{%- endif -%}
{%- endmacro %}`;
/** "within the hour", "in about 7 hours", "in about 1½ days" (the Reservoir card's inAbout). */
const IN_ABOUT = `{%- macro in_about(t) -%}
{%- set hours = (as_timestamp(t) - as_timestamp(now())) / 3600 -%}
{%- set days = hours / 24 -%}
{%- if hours < 1 -%}within the hour
{%- elif hours < 20 -%}in about {{ hours | round | int }} hour{{ '' if (hours | round | int) == 1 else 's' }}
{%- elif days < 3 -%}{%- set halves = (days * 2) | round / 2 -%}in about {{ halves | int if halves >= 1 else '' }}{{ '½' if halves % 1 else '' }} day{{ 's' if halves > 1 else '' }}
{%- else -%}in about {{ days | round | int }} days
{%- endif -%}
{%- endmacro %}`;
/** A sentence's first letter in capitals, the rest as it is. */
const CAP = `{%- macro cap(text) -%}{{ (text[:1] | upper) ~ text[1:] }}{%- endmacro %}`;
/** A percentage as the Reservoir card says it: "5%", "0.4%". */
const PCT = `{%- macro pct(v) -%}{{ (v | round | int) if v >= 1 else (v | round(1)) }}%{%- endmacro %}`;

/** What the card's template sets up first: its rooms, its colours and the macros it uses. */
function prelude(rooms: CardRoom[], colours: Colours | null, macros: string[]): string {
  const list = rooms.map((room) => `{"name": ${jinjaString(room.name)}, "px": "${room.prefix}"}`);
  const palette = colours
    ? Object.entries(colours)
        .filter(([key]) => key !== "accent")
        .map(([key, value]) => `"${key}": "${value}"`)
        .join(", ")
    : "";
  return [
    `{%- set rooms = [${list.join(", ")}] %}`,
    ...(colours ? [`{%- set c = {${palette}} %}`] : []),
    ...macros,
  ].join("\n");
}

/** A coloured dot, in the PHASE looks only: `key` is a Jinja expression for the colour's name. */
const dot = (colours: Colours | null, key: string) =>
  colours ? `<font color="{{ c.get(${key}, c.info) }}">●</font> ` : "";
const heading = (colours: Colours | null, icon: string, title: string) =>
  colours
    ? `### <font color="${colours.accent}"><ha-icon icon="${icon}"></ha-icon> ${title}</font>`
    : `### ${title}`;

function nextBody(colours: Colours | null): string {
  return `{%- for r in rooms %}
{%- set why = down(r) | trim %}
{%- set e = states.sensor['crop_steering_' ~ r.px ~ 'next_event'] %}
{%- if why %}
- **{{ r.name }}** · ${dot(colours, "'critical'")}{{ why }}
{%- elif e is none or e.state in ('unknown', 'unavailable') %}
- **{{ r.name }}** · {{ e.attributes.get('what') or 'Nothing coming up yet' if e is not none else 'Nothing from the controller yet' }}
{%- else %}
{%- set t = as_local(as_datetime(e.state)) %}
{%- set guess = e.attributes.get('estimate') %}
- **{{ r.name }}** · ${dot(colours, "e.attributes.get('phase')")}{{ e.attributes.get('what') }}{{ ' · ' ~ e.attributes.get('who') if e.attributes.get('who') else '' }}<br>**{{ '≈ ' if guess else '' }}{{ day(t) }}{{ clock(t) }}**, {{ until(t, guess) }}
{%- endif %}
{%- endfor %}`;
}

function refillBody(colours: Colours | null): string {
  return `{%- for r in rooms %}
{%- set s = states.sensor['crop_steering_' ~ r.px ~ 'refill_needed_by'] %}
{%- if s is none %}
- **{{ r.name }}** · No estimate from the controller yet
{%- elif s.state in ('unknown', 'unavailable') %}
- **{{ r.name }}** · {{ 'More than 30 days away' if s.attributes.get('far') else 'Not known yet. ' ~ (s.attributes.get('reason') or '') }}
{%- else %}
{%- set t = as_datetime(s.state) %}
{%- set a = s.attributes %}
- **{{ r.name }}** · {{ 'refills itself by' if a.get('self_refilling') else 'needs refilling by' }} ${colours ? `<font color="${colours.accent}">` : ""}**{{ around(t) }}**${colours ? "</font>" : ""}<br>{{ cap(in_about(t) | trim) }}, at {{ 'its ' ~ pct(a.minimum) ~ ' minimum' if (a.get('minimum') or 0) > 0 else 'empty' }}. It's at {{ pct(a.level) }} and used {{ pct(a.per_day) }} in the last day.
{%- if a.get('remind_at') %} The reminder to refill comes at {{ pct(a.remind_pct) }}, {{ around(as_datetime(a.remind_at)) }}.{%- endif %}
{%- endif %}
{%- endfor %}`;
}

/** A room's notices for the template: the controller's (sensor needs_you), or only that its report
 * can't be trusted (DOWN). Sets `why` and `notices`. */
const NOTICES = `{%- set why = down(r) | trim %}
{%- set n = states.sensor['crop_steering_' ~ r.px ~ 'needs_you'] %}
{%- set notices = [{'severity': 'critical', 'title': why}] if why else (n.attributes.get('notices') or [] if n is not none else []) %}`;

function needsBody(colours: Colours | null, address: string): string {
  return `{%- set ns = namespace(any=false) %}
{%- for r in rooms %}
${NOTICES}
{%- for i in notices %}
{%- set ns.any = true %}
- ${dot(colours, "i.severity")}**{{ r.name }}** · {{ i.title }}
{%- endfor %}
{%- endfor %}
{%- if not ns.any %}
${colours ? `<font color="${colours.ok}"><ha-icon icon="mdi:check-circle-outline"></ha-icon></font> ` : ""}Nothing needs you.
{%- endif %}

[Open PHASE Control](${address})`;
}

function glanceBody(colours: Colours | null): string {
  // A Markdown table runs on to the next line that isn't blank: the blank line after it stays (no
  // whitespace control on the tag that follows it).
  return `{%- for r in rooms %}
{%- set d = states.sensor['crop_steering_' ~ r.px ~ 'engine_config'] %}
{%- set zones = d.attributes.get('active_zone_ids') or [] if d is not none else [] %}
{%- set names = d.attributes.get('zone_names') or {} if d is not none else {} %}
{%- set z = 'sensor.crop_steering_' ~ r.px %}
${NOTICES}
{%- set e = states.sensor['crop_steering_' ~ r.px ~ 'next_event'] %}
{%- set next = not why and e is not none and e.state not in ('unknown', 'unavailable') %}
{{ '' if loop.first else '\n' }}${heading(colours, TITLES.glance.icon, "{{ r.name }}")}

| Zone | Phase | VWC | EC | Today |
|:--|:--|--:|--:|--:|
{%- for n in zones %}
{%- set phase = states(z ~ 'zone_' ~ n ~ '_phase') %}
| {{ names.get(n | string) or 'Zone ' ~ n }} | ${dot(colours, "phase")}{{ phase if phase in ['P0', 'P1', 'P2', 'P3'] else '-' }} | {{ num(states(z ~ 'vwc_zone_' ~ n), '%') }} | {{ num(states(z ~ 'ec_zone_' ~ n), '') }} | {{ num(states(z ~ 'zone_' ~ n ~ '_daily_water_app'), ' L') }} |
{%- endfor %}

{% if next %}
{%- set t = as_local(as_datetime(e.state)) %}
{%- set guess = e.attributes.get('estimate') %}
**Next** · {{ e.attributes.get('what') }}{{ ' · ' ~ e.attributes.get('who') if e.attributes.get('who') else '' }}, {{ '≈ ' if guess else '' }}{{ day(t) }}{{ clock(t) }}<br>
{%- endif %}
{%- for i in notices %}
${dot(colours, "i.severity")}{{ i.title }}<br>
{%- else %}
Nothing needs you.
{%- endfor %}
{%- endfor %}`;
}

function waterBody(): string {
  return `{%- for r in rooms %}
{%- set d = states.sensor['crop_steering_' ~ r.px ~ 'engine_config'] %}
{%- set zones = d.attributes.get('active_zone_ids') or [] if d is not none else [] %}
{%- set names = d.attributes.get('zone_names') or {} if d is not none else {} %}
{%- set one = d is not none and d.attributes.get('plumbing') == 'pump_one_valve' %}
{%- set ns = namespace(litres=0, shots=0, known=0, each=[]) %}
{%- for n in zones %}
{%- set w = states('sensor.crop_steering_' ~ r.px ~ 'zone_' ~ n ~ '_daily_water_app') %}
{%- set k = states('sensor.crop_steering_' ~ r.px ~ 'zone_' ~ n ~ '_irrigation_count_app') %}
{%- if is_number(w) %}
{%- set ns.litres = ns.litres + w | float %}
{%- set ns.known = ns.known + 1 %}
{%- set ns.each = ns.each + [(names.get(n | string) or 'Zone ' ~ n) ~ ' ' ~ (w | float | round(1)) ~ ' L'] %}
{%- endif %}
{%- if is_number(k) %}
{%- set ns.shots = ([ns.shots, k | int] | max) if one else ns.shots + k | int %}
{%- endif %}
{%- endfor %}
{%- if ns.known %}
- **{{ r.name }}** · **{{ ns.litres | round(1) }} L** in {{ ns.shots }} shot{{ '' if ns.shots == 1 else 's' }}{{ '<br>' ~ ns.each | join(', ') if ns.each | length > 1 else '' }}
{%- else %}
- **{{ r.name }}** · Nothing from the controller yet
{%- endif %}
{%- endfor %}`;
}

/** The card, ready to paste into a Home Assistant dashboard (Add card → Manual). `address` is where
 * its link opens PHASE Control (dashboardAddress). */
export function cardYaml(
  kind: CardKind,
  look: CardLook,
  rooms: CardRoom[],
  hour12: boolean,
  address = "/phase-control",
): string {
  const colours = look === "plain" ? null : COLOURS[look];
  const clock = clockMacro(hour12);
  const macros: Record<CardKind, string[]> = {
    next: [clock, DAY, UNTIL, AGO, DOWN],
    refill: [clock, AROUND, IN_ABOUT, CAP, PCT],
    glance: [clock, DAY, AGO, DOWN, NUM],
    needs: [AGO, DOWN],
    water: [],
  };
  const body = {
    next: nextBody,
    refill: refillBody,
    glance: glanceBody,
    needs: needsBody,
    water: waterBody,
  }[kind](colours, address);
  const { title, icon } = TITLES[kind];
  const lines = [
    prelude(rooms, colours, macros[kind]),
    ...(colours && title ? [heading(colours, icon, title)] : []),
    body,
  ].join("\n");
  const content = lines
    .split("\n")
    .map((line) => (line ? `  ${line}` : ""))
    .join("\n");
  return [
    "type: markdown",
    ...(!colours && title ? [`title: ${title}`] : []),
    "content: |-",
    content,
    "",
  ].join("\n");
}
