# Charts

`node asst.mjs chart SPEC.json` draws a picture from a small JSON spec and prints the PNG's path. `-` reads the spec from stdin. `--theme` and `--light` change the look without touching the spec. Below the path it lists what's cut off, overlaps or can't be read.

```json
{"kind": "bars", "title": "Tea sells best by far", "subtitle": "Cups sold last week", "data": [["Green tea", 412], ["Flat white", 305]]}
```

## Pick a kind

| To show | Use |
|---|---|
| amounts next to each other | `bars` |
| something over time | `line`, or `bars` for a few periods |
| parts of a total | `donut`, up to 8 parts |
| how far along things are | `progress` |
| how two numbers relate | `scatter` |
| patterns by hour, day or category | `heatmap`, `calendar` |
| what happens when | `timeline` |
| a few big numbers | `stats` |
| before and after | `compare` |
| who's first | `ranking` |
| steps and how they connect | `flow` |
| several of these in one picture | `sheet` |
| anything else | `custom` |

## Good charts

- The title says what the chart shows, in up to about 30 characters. What was measured, and when, goes in `subtitle`.
- Discord shows it small, so show less: up to 8 bars, 4 lines or 7 boxes read best.
- `highlight` puts one thing in color and the rest in the background. Use it when the title is about that one thing.
- Lengths are always true. A bar that's too short to see stays that way.

## For every kind

| Field | |
|---|---|
| `title`, `subtitle`, `note` | `note` goes at the bottom, for a source or a caveat |
| `theme` | a hex color, or `Maple Rose`, `Terracotta`, `Amber Gold`, `Forest Sage`, `Ocean Teal`, `Cobalt Blue`, `Indigo Iris`, `Plum Violet` |
| `mode` | `dark` (default) or `light` |

Where a kind lists them:

- `unit` goes after the number exactly as written, so `"unit": " km"` needs its space. `$`, `€` and other currency signs go in front.
- `decimals` sets how many to show. Leave it out normally.
- `highlight` is a label or a list of them.
- `colors` is an object from a label or series name to a color: `1` to `8` for the theme's own series colors, `primary`, `secondary`, `tertiary`, `good`, `bad`, `muted`, `red`, `orange`, `yellow`, `green`, `teal`, `cyan`, `blue`, `purple`, `pink`, or a hex color. Leave it out normally, the theme's 8 colors also work for color blind people. Simple `bars` are all one color, and `"many"` gives each its own.
- Dates look like `2026-01-31`, `2026-01-31 14:00`, `2026-01` or `14:00`. Times are shown as written. One with a time zone is turned into this computer's time.
- `null` is a missing value.

## Kinds

### bars

```json
{"kind": "bars", "title": "Every quarter beat last year", "unit": "$", "series": ["2025", "2026"], "data": [["Q1", 15500, 18200], ["Q2", 16200, 21000]]}
```

Rows are `[label, value]`, or `[label, value, value, ...]` with `series` to name the values. Up to 40 rows.
Optional: `stacked`, `sort` (biggest first), `direction` (`horizontal` or `vertical`, picked by itself), `goal` (`{"value": 200, "label": "break even"}`), `unit`, `decimals`, `highlight`, `colors`.

### line

```json
{"kind": "line", "title": "Sign-ups doubled after launch", "series": ["Web", "Phone"], "events": [["2026-03-02", "launch"]], "data": [["2026-02-16", 140, 95], ["2026-03-02", 210, 130], ["2026-03-16", 260, null]]}
```

Rows are `[x, value, ...]`. `x` is a date, a number, or any label for even steps. Use `"kind": "area"` to fill it, and `stacked` for parts of a total over time.
Optional: `events`, `goal`, `from` and `to` (the range of the scale), `xLabel`, `unit`, `decimals`, `highlight` and `colors` by series name.

### donut

```json
{"kind": "donut", "title": "Rent eats half the budget", "unit": "$", "data": [["Rent", 1450], ["Food", 520], ["Fun", 340]]}
```

Percentages are worked out. The middle shows the total, or your own `center` and `centerLabel`.
Optional: `"style": "bar"` for one split bar, `unit`, `decimals`, `highlight`, `colors`.

### progress

```json
{"kind": "progress", "title": "The move is nearly done", "data": [["Boxes packed", 86], ["Pages read", 340, 500]]}
```

Rows are `[label, percent]`, or `[label, value, maximum]`. Up to 10.
Optional: `"style": "ring"` (up to 4), `max` for all rows, `unit`, `decimals`, `highlight`, `colors`.

### scatter

```json
{"kind": "scatter", "title": "Bigger flats cost less per metre", "xLabel": "size", "xUnit": " m²", "yLabel": "price per m²", "yUnit": "$", "data": [["Old town", 34, 92, "centre"], ["Lake", 88, 49, "suburb"]]}
```

Rows are `[label, x, y]`, with a group as an optional fourth value and a size as a fifth. Say in the subtitle what the size means.
Optional: `labels` (`all`, `highlight` or `none`), `highlight` and `colors` by label or group.

### heatmap

```json
{"kind": "heatmap", "title": "Evenings are the busiest", "columns": ["morning", "noon", "evening"], "data": [["Mon", 3, 12, 42], ["Tue", 5, null, 38]]}
```

Values below zero get a second color. Up to 40 rows and 60 columns.
Optional: `values` (`false` hides the numbers), `unit`, `decimals`.

### calendar

```json
{"kind": "calendar", "title": "A month of running", "unit": " km", "data": [["2026-05-01", 5], ["2026-05-03", 8]]}
```

One value per day, up to a year. Values on the same day are added up.
Optional: `unit`, `decimals`.

### timeline

```json
{"kind": "timeline", "title": "The garden is ready by June", "now": "2026-04-20", "data": [["Plan beds", "2026-03-02", "2026-03-15", "design"], ["Planting", "2026-05-01", "2026-05-24", "plants"], ["Opening", "2026-06-01"]]}
```

Rows are `[label, start, end, group]`. The end day counts too. Without an end it's a single moment, and with a group it needs `null` there. Rows with the same label share a line. With times like `22:00` an earlier end is on the next day.
Optional: `now`, `highlight`, `colors` by label or group.

### stats

```json
{"kind": "stats", "title": "A strong month", "cards": [{"label": "Orders", "value": 1284, "change": 12, "trend": [30, 38, 41, 52]}, {"label": "Returns", "value": 31, "change": -22, "up": "bad"}]}
```

Up to 8 cards. `value` is a number or a short text. `change` is in percent unless `changeUnit` says otherwise. `up` is what a rise means: `good` (default), `bad` or `neutral`.
Optional per card: `unit`, `decimals`, `note`, `trend`, `color`.

### compare

```json
{"kind": "compare", "title": "Every page loads faster", "up": "bad", "unit": "s", "data": [["Home", 4.2, 1.8], ["Search", 3.1, 1.2]]}
```

Rows are `[label, before, after]`. One row gives two big numbers. The change is worked out.
Optional: `series` for other names than before and after, `up`, `unit`, `decimals`, `highlight`, `colors`.

### ranking

```json
{"kind": "ranking", "title": "Quiz night standings", "unit": " pts", "data": [["The Owls", 42, "3 wins"], ["Table Nine", 38]]}
```

Biggest first, ties share a place. Up to 15 rows, with a short note as an optional third value. When the smallest is best, sort the rows yourself and set `"sort": false`.
Optional: `unit`, `decimals`, `highlight`, `colors`.

### flow

```json
{"kind": "flow", "title": "What happens to a bug report", "arrows": [["Report", "Can we repeat it?"], ["Can we repeat it?", "Fix it", "yes"], ["Can we repeat it?", "Ask for details", "no"]], "boxes": [{"name": "Fix it", "note": "usually a day"}]}
```

Boxes come from the arrows, and it lays itself out. `boxes` is only for extras: `note`, `color`, and `shape` (`box`, `pill` or `cut`).
Optional: `highlight`, `direction` (`right` or `down`, picked by itself).

### sheet

```json
{"kind": "sheet", "title": "The best month yet", "charts": [{"kind": "stats", "wide": true, "cards": [{"label": "Guests", "value": 3120}]}, {"kind": "donut", "title": "Orders", "data": [["Coffee", 48], ["Cake", 27]]}, {"kind": "bars", "title": "By day", "data": [["Sat", 710], ["Sun", 500]]}]}
```

`charts` holds up to 8 specs, two next to each other. `"wide": true` gives one the full width. `theme` and `mode` go on the sheet. Three or four charts are plenty.
Optional: `columns` (1 or 2).

### custom

```json
{"kind": "custom", "title": "Three plans", "html": "<div class='row'><div class='card tonal'><h2>Basic</h2><div class='big'>$9</div></div><div class='card primary'><h2>Team</h2><div class='big'>$29</div></div></div>"}
```

Your own `html` or `svg`, only for what no other kind can do. A `.html` or `.svg` file instead of a spec works too. It gets the theme's font and colors, and the space is 900 wide (`width` changes that).

- Colors are CSS variables: `var(--primary)`, `--on-primary`, `--primary-container`, `--on-primary-container`, the same for `secondary` and `tertiary`, `--surface-container-highest`, `--on-surface`, `--on-surface-variant`, `--outline-variant`, `--series-1` to `--series-8` with `--on-series-1` to `--on-series-8`, `--good`, `--bad`.
- HTML classes: `row`, `stack`, `card` (with `primary`, `tonal`, `secondary` or `tertiary`), `big`, `pill`.
- Shapes for SVG, also inside HTML: `<use href="#sunny" x="0" y="0" width="200" height="200" fill="var(--series-2)"/>`. There are `circle`, `square`, `triangle`, `wedge`, `diamond`, `clover`, `pentagon`, `sunny`, `cookie`, `cookie6`, `cookie9` and `cookie12`.
- An SVG needs a `viewBox`. In a 900 wide one, text should be 22 or bigger.
- Scripts, links, files and anything from the internet are taken out, and it says so. Pictures only work as `data:image/png;base64,...`.
