# EdgeBoard accessibility audit: WCAG 2.2 A and AA

**Date:** November 30, 2026
**Standard:** WCAG 2.2, levels A and AA
**Result:** EdgeBoard meets every applicable WCAG 2.2 A and AA success
criterion that this audit could test. One failure was found and fixed (chart
text under text spacing), along with a clipped chart label the owner
reported. Two improvements beyond the requirements were also made. Every
check a script can repeat now runs in `npm test`, on macOS, Windows, and
Linux.

## Scope

Every page, in every state that can be produced:

- **Slate pages** (yesterday, today, tomorrow) with:
  - pregame cards: Line check, flags, Upset Potential, trend row, injuries, pick form
  - finished cards: score heading, winner, recap
  - a card you have already picked: your pick, the update form, changes since your pick
- **Review** with 70 real picks (the learning curve, the confidence chart, every graded pick), and with only a few picks
- **Insights** with full lineup history (every research section and chart), and without history
- **Error pages:** 404, and a refused pick (400)
- **Each page:**
  - in light and dark schemes
  - at 1280px, at 640px (a 1280px window at 200% zoom), and at 320px
  - with every disclosure closed (as first seen) and with every disclosure open

The audit ran in a throwaway copy, never on real data.

## Method

1. **axe-core** with the WCAG 2.0, 2.1, and 2.2 A and AA rule sets, on every page and state above.
2. **Scripted checks** for what axe cannot see or does not test:
   - text and marks inside SVG charts (axe skips SVG text)
   - chart text clipped at a drawing's edge
   - WCAG text spacing (1.4.12): line height 1.5, letter spacing 0.12em, word spacing 0.16em, paragraph spacing 2em, injected on every page
   - target size with the spacing exception measured (2.5.8)
   - a Tab walk through every page: reach, visible focus, focus ring contrast, and focus not covered (2.1.1, 2.1.2, 2.4.3, 2.4.7, 2.4.11, 1.4.11)
   - contrast of control boundaries and chart marks (1.4.11)
   - page structure: language, title with the exact wordmark, one `h1`, heading order, skip link, landmarks
3. **Manual review** of markup and wording for criteria a script cannot judge:
   - meaning carried by color
   - error messages and instructions
   - label in name
   - consistent naming
   - time limits

## Findings and fixes

| # | Criterion | Where | Finding | Status |
|---|---|---|---|---|
| 1 | 1.4.10 Reflow, 1.3.1 | Review, learning curve | The end labels ("Market 68%") were clipped at the chart's right edge. Reported by the owner. | **Fixed.** The margin is sized from the longest label, for the widest common font. Tied values center on the line. The chart is drawn wide and narrow so text stays near 12px. A test checks every chart label sits inside its drawing. |
| 2 | 1.4.12 Text Spacing | Every chart | With WCAG text spacing, chart text ran past its drawing and was cut off: axis labels, end labels, and long forest-plot labels at 320px. | **Fixed.** Charts let text show past their edge instead of cutting it off, and forest-plot labels wrap at 34 characters. A test injects WCAG spacing on every page at 320px and 1280px and fails on any lost text. |
| 3 | 1.4.10 (same cause as 1) | Learning curve, Linux | GitHub's Linux run caught "Market 65%" 4px past the edge, because Linux's fallback bold font is wider. | **Fixed** by the wider margin estimate in 1. |
| 4 | 1.4.11 Non-text Contrast | Dark scheme buttons | The indigo button fill was 2.24:1 against the dark card. **Not a failure:** each button's text (7.9:1) identifies it, and WCAG does not require a boundary then. | **Improved.** Dark-scheme buttons are now light indigo with dark text: 8.9:1 against the card, text 8.9:1. |
| 5 | 2.4.1, 3.2.3 (advisory) | Error pages | The 404 and refused-pick pages had no site header or skip link. **Not a failure:** a page with no repeated blocks needs no bypass, and 3.2.3 asks for consistent order, not navigation on every page. | **Improved.** Error pages now carry the same header, navigation, and skip link as every page. A test checks them in both schemes at 320px, including axe. |

**Observation, not changed:** on the very first start, until the first build finishes (a few seconds), pages are served before the stylesheet exists, so they show unstyled. Unstyled HTML stays fully accessible, and this happens once per computer.

## Results by success criterion

Status is one of: **Pass**, **Pass after fix** (see the table above), or **Not applicable**, with the reason.

### Perceivable

| Criterion | Status | Evidence |
|---|---|---|
| 1.1.1 Non-text Content (A) | Pass | Each chart is `role="img"` named by its visible summary. Check and X icons carry visually hidden "Correct" / "Incorrect". The Upset Alert's warning shape is hidden and the alert is named in words. |
| 1.2.1 to 1.2.5 Time-based Media (A, AA) | Not applicable | No audio or video. |
| 1.3.1 Info and Relationships (A) | Pass after fix 1 | One `h1` per page, headings in order, tables with captions and row and column headers, lists as lists, the team choice in a `fieldset` with a `legend`, every field labelled. |
| 1.3.2 Meaningful Sequence (A) | Pass | Reading order follows the visual order. The two learning-curve drawings never both reach assistive technology. |
| 1.3.3 Sensory Characteristics (A) | Pass | Instructions do not rely on shape or position alone ("Show the numbers", named sections). |
| 1.3.4 Orientation (AA) | Pass | No orientation lock. Pages work at 320px wide and on desktops. |
| 1.3.5 Identify Input Purpose (AA) | Not applicable | No fields collect information about the user. |
| 1.4.1 Use of Color (A) | Pass | Every signal is also in words or shape: the winner named in text, weak flags with a "Weak:" label and dashed border, chart series as solid, dashed, and dotted lines labelled at their ends, this season as hollow rings against filled dots. |
| 1.4.2 Audio Control (A) | Not applicable | No audio. |
| 1.4.3 Contrast (Minimum) (AA) | Pass after fix (see the December 22 slate addendum) | axe on all HTML text, and a test on all SVG chart text (axe skips it): 4.5:1 or better in both schemes. |
| 1.4.4 Resize Text (AA) | Pass | At 640px (200% zoom of a 1280px window) no page scrolls sideways and no content is lost. Chart text is real text and scales with zoom. |
| 1.4.5 Images of Text (AA) | Pass | No images of text. Chart labels are SVG text. |
| 1.4.10 Reflow (AA) | Pass after fixes 1 and 3 | No sideways scrolling at 320px or at 200% zoom, with disclosures closed and open. Research tables scroll inside named, keyboard-reachable regions, as data tables are allowed to. |
| 1.4.11 Non-text Contrast (AA) | Pass (improved by 4) | Chart marks, reference lines, and control boundaries are 3:1 or better in both schemes. Focus rings are 3:1 or better against their surroundings. Marks stay visible in forced colors. |
| 1.4.12 Text Spacing (AA) | Pass after fix 2 | WCAG spacing injected on every page at 320px and 1280px: no sideways scrolling, nothing cut off, no chart text lost. |
| 1.4.13 Content on Hover or Focus (AA) | Not applicable | No hover or focus pop-ups. Disclosures open only when activated. |

### Operable

| Criterion | Status | Evidence |
|---|---|---|
| 2.1.1 Keyboard (A) | Pass | A scripted Tab walk reaches every shown control on every page, in both schemes. A radio group is one stop, with arrow keys inside. |
| 2.1.2 No Keyboard Trap (A) | Pass | Tab leaves every page. No widget holds focus. |
| 2.1.4 Character Key Shortcuts (A) | Not applicable | No keyboard shortcuts. |
| 2.2.1 Timing Adjustable (A) | Pass | No timeouts. Picks close at tip-off, a real-time event, which this criterion exempts. |
| 2.2.2 Pause, Stop, Hide (A) | Not applicable | Nothing moves, blinks, or updates on its own. |
| 2.3.1 Three Flashes or Below Threshold (A) | Not applicable | Nothing flashes. |
| 2.4.1 Bypass Blocks (A) | Pass (improved by 5) | A skip link to `#main` is the first Tab stop on every page, now including error pages. |
| 2.4.2 Page Titled (A) | Pass | Each title names the page and the EdgeBoard wordmark exactly. |
| 2.4.3 Focus Order (A) | Pass | Tab order follows reading order. No positive `tabindex`. |
| 2.4.4 Link Purpose (In Context) (A) | Pass | Link text names its destination ("Back to the game", "Download all your picks as a spreadsheet"). |
| 2.4.5 Multiple Ways (AA) | Pass | Every page links to every other page through the primary navigation, and slates also through date navigation. |
| 2.4.6 Headings and Labels (AA) | Pass | Headings and labels describe their content. |
| 2.4.7 Focus Visible (AA) | Pass | A 3px focus ring with a 2px offset on every control, checked on every Tab stop in both schemes. |
| 2.4.11 Focus Not Obscured (Minimum) (AA) | Pass | No sticky or fixed content covers a focused control. Checked at every Tab stop. |
| 2.5.1 Pointer Gestures (A) | Not applicable | No path-based or multipoint gestures. |
| 2.5.2 Pointer Cancellation (A) | Pass | Only native links, buttons, and disclosures, which act on release. |
| 2.5.3 Label in Name (A) | Pass | Accessible names match visible labels. No `aria-label` overrides visible text on controls. |
| 2.5.4 Motion Actuation (A) | Not applicable | Nothing responds to device motion. |
| 2.5.7 Dragging Movements (AA) | Not applicable | No dragging. |
| 2.5.8 Target Size (Minimum) (AA) | Pass | Every control is 24 by 24px or meets the spacing exception, measured on every page at 320px and 1280px, with disclosures closed and open. Buttons and navigation links are 44px tall. Inline links in sentences are exempt. |

### Understandable

| Criterion | Status | Evidence |
|---|---|---|
| 3.1.1 Language of Page (A) | Pass | `lang="en"` on every page, including error pages. |
| 3.1.2 Language of Parts (AA) | Not applicable | No passages in another language. Team and player names are proper names. |
| 3.2.1 On Focus (A) | Pass | Focus never submits, opens, or moves anything. |
| 3.2.2 On Input (A) | Pass | Choosing a team or confidence changes nothing until you press the button. |
| 3.2.3 Consistent Navigation (AA) | Pass (improved by 5) | The same header and navigation, in the same order, on every page. |
| 3.2.4 Consistent Identification (AA) | Pass | The same functions have the same names across pages (for example "Show the numbers", "Update my pick"). |
| 3.2.6 Consistent Help (A) | Not applicable | No help mechanism. |
| 3.3.1 Error Identification (A) | Pass | A refused pick returns a page that names the problem ("Choose your confidence, from 1 (coin flip) to 5 (lock)."). Required fields are also marked `required`, so the browser names a missing one first. |
| 3.3.2 Labels or Instructions (A) | Pass | Every field is labelled. The reasoning field says it is required and why. |
| 3.3.3 Error Suggestion (AA) | Pass | Each error says how to fix it. |
| 3.3.4 Error Prevention (Legal, Financial, Data) (AA) | Not applicable | Picks are personal notes, not legal or financial commitments. They can still be changed until tip-off. |
| 3.3.7 Redundant Entry (A) | Pass | The update form keeps your team, confidence, and reasoning. |
| 3.3.8 Accessible Authentication (Minimum) (AA) | Not applicable | No sign-in. |

### Robust

| Criterion | Status | Evidence |
|---|---|---|
| 4.1.2 Name, Role, Value (A) | Pass | Native elements throughout. Disclosures are `details` and `summary`, and announce open or closed with no JavaScript. axe finds no violations. |
| 4.1.3 Status Messages (AA) | Not applicable | Saving reloads the page and returns to the game's card, a change of context, not a status message. Pages run no scripts, so nothing updates in place. |

## Checker errors corrected during the audit

The first pass of the scripted checks reported problems that were not real, and they were corrected before any conclusion:

- **Contrast misread.** Colors written as `color(srgb …)`, which `color-mix()` produces, were read on a 0 to 255 scale instead of 0 to 1. A focus ring measured 2.64:1 when it is about 7:1.
- **Hidden controls counted.** Chromium reports a size for content inside a closed disclosure, so controls that are not Tab stops until opened were counted as unreachable.
- **Radio groups.** Each radio button was counted as a Tab stop, when a group takes one.
- **Rotated text.** A rotated axis title was measured before rotation, so it looked clipped.
- **Visually hidden text.** Table captions hidden on purpose for screen readers were counted as content cut off.
- **Targets measured only open.** The target-size check first measured pages only with every disclosure open, which spreads controls apart. It now measures the page as first seen too, and applies the spacing exception's second rule: undersized targets' circles must not overlap each other.

## Guards now in `npm test`

These run on every change, on macOS, Windows, and Linux:

- axe-core, WCAG 2.2 A and AA, every page, light and dark, and error pages at 320px
- WCAG text spacing on every page at 320px and 1280px, including the learning curve with real picks
- reflow at 320px and at 200% zoom
- target size, with disclosures closed and open, at 320px and 1280px
- the Tab walk: reach, visible focus, focus ring contrast, not covered, in both schemes
- SVG chart text contrast in both schemes
- chart marks at 3:1 in both schemes, and visible in forced colors
- every chart label inside its drawing, at desktop and phone widths
- each chart named by its visible summary, with its numbers in a table

Each guard was broken on purpose once to confirm it fails.

## Addendum: the slate redesign (November 30, 2026)

The slate gained the "Tonight at a glance" board, an answer-first pregame card, and quick picks. Each new part was designed to the same baseline and is covered by the guards above, plus these:

| Part | Criteria | How it meets them | Guard |
|---|---|---|---|
| Board table | 1.3.1, 1.4.10 | A real table named by its heading, a header cell per game row, and row groups. On narrow screens rows stack into labelled lines. Chromium keeps table semantics when CSS restacks rows but Safari drops them, so every part carries an explicit role. The visible labels are hidden from screen readers, since the headers already name each cell. | Named table with 7 column headers at 1280 and 320px. Explicit roles on every part. |
| Bulk pick boxes | 3.3.2, 2.5.8, 3.2.2 | Each box is labelled "Pick BOS" and is 24px. Boxes start checked, and nothing saves until you choose a confidence and press the button. The result page lists what was saved and what was skipped, with reasons. | End-to-end bulk pick. Target size at both widths. |
| Confidence buttons | 1.3.1, 2.1.1, 2.4.7, 1.4.1, 1.4.11 | Real radio buttons in a fieldset with a legend that spells out the scale. Arrow keys move between them. The focused one shows a 3px ring, and the chosen one is filled, a change in lightness, not hue alone. The borders are 3:1 or better against the card and the panel. Forced colors use Highlight. | Arrow keys, ring, and fill tested, then each broken once. |
| Team buttons | 2.5.3, 1.4.1 | The visible text ("Pick MIN Market and stats") is the accessible name. Both buttons share colors and width, so the design never steers a side. | Equal colors and width tested. |
| Win bar | 1.1.1, 1.4.1 | Decorative and hidden from screen readers. Both percentages are text, with "Chance to win" read first. | axe, contrast checks. |
| Upset Alert banner | 1.4.1 | Says "Upset Alert:" in words, with a warning shape. Color only helps the eye. | axe in both schemes. |
| Disclosures | 2.4.6, 4.1.2 | Native details and summary, each naming its contents ("Injuries and lineups · MIN 3 out, SAC 2 out"). | Tab walk, target size closed and open. |

The text spacing check now also skips content clipped to 1px for screen readers, like the board's column headers on phones, instead of reporting it as lost.

## Addendum: chart legends (December 22, 2026)

Each of the five charts now has a legend below it: what the chart shows, then a list pairing each symbol with its meaning. It replaces the one-line keys.

- **1.4.1 Use of Color, 1.3.3 Sensory Characteristics:** each item names its symbol in words ("Ring", "Dashed line"), so the meaning never depends on seeing a shape or color.
- **1.1.1, 1.3.1:** symbols are hidden from screen readers. The items are a real list, named by "How to read it:".
- **1.4.11:** symbols use the chart's own classes, so they keep its contrast in light, dark, and forced colors.

Guards: a unit test compares the marks each chart draws with the marks its legend explains. A browser test checks each legend's place, list, names, and colors.

## Addendum: slate page audit (December 22, 2026)

**Correction:** the 1.4.3 row above first said Pass, but in the dark scheme the solid buttons' text fell to 1.78:1 on hover. The dark button color changed during the first audit and its hover color did not. axe does not check hover states.

| # | Criterion | Finding | Fix |
|---|---|---|---|
| 1 | 1.4.3 (AA) | Dark scheme: solid button text at 1.78:1 on hover. | A hover color for each scheme. A test hovers every kind of button on every page in both. |
| 2 | High contrast (advisory) | The chosen confidence number could be hidden by the box the browser paints behind text. Seen in emulation. | `forced-color-adjust: none` on the chosen segment. To confirm on Windows. |
| 3 | Status after saving (advisory) | A bulk pick returned to the board without saying what was saved. | "Saved: 3 picks with confidence 2: BOS, OKC, MIN." appears once under the board's heading and describes the board, where focus lands. |
| 4 | 3.3.2 (advisory) | Nothing said confidence was required until the browser stopped you. | "(required)" in the question, and in the full forms. |
| 5 | Landmark names (best practice) | Every card's form was named "Your call". | The name now includes the matchup. |
| 6 | 1.3.1, valid markup (advisory) | A hidden "Game cards" heading sat level with the cards under it, and the lineups had a stray `</p>`. | Both removed. |

## Addendum: slate refresh (December 25, 2026)

The slate card became a scoreboard over quieter numbers, with about 44% fewer words. What was checked:

- **1.1.1, 1.4.1:** the court lines and the win bar are decoration, hidden from screen readers. Both chances are text, read as "Chance to win". No meaning rests on color.
- **1.4.3, 1.4.11:** axe in both schemes on every page, plus the hover and chart checks, with the new colors.
- **1.4.10, 1.4.12, 2.5.8:** no sideways scroll at 320px, no text lost with WCAG spacing, and targets of 24px or more. The court lines are dropped on narrow cards so nothing sits behind text.
- **1.3.1, 2.4.6:** "Your call" stays as a heading for screen readers, and each form is named by its game.
- **Reading load:** a test fails any card that says more than 150 words before something is opened.
- **Font:** served by the app under `font-src 'self'`. If it does not load, text falls back to Arial Narrow or Arial.

## Addendum: Insights refresh (December 25, 2026)

Insights took the slate's look, with about 71% fewer words before anything is opened. What was checked:

- **axe:** clean in light and dark, at 320px, 1280px, and 1920px, with every section closed and with every section open.
- **1.4.10:** no sideways page scroll at 320px. Research tables still scroll inside their own named, focusable box.
- **1.3.2, 2.4.3:** the two columns read in the same order as "Short answers", and stack in that order on a phone.
- **2.4.4, 2.4.6:** each short answer links to its card by the card's own heading, and a test keeps the two matching.
- **1.1.1, 1.4.1:** the scoreboard's court lines and bar are decoration. Both rates are text.
- **Charts:** the plain-English legends stay visible below each chart.

## Addendum: Insights findings without charts (December 25, 2026)

The three Insights charts and their legends were replaced, because the legends sat too far from the marks they explained. Every number now has its meaning beside it.

- **1.1.1, 1.3.1:** the findings are headings and lists. The 100-square pictures are hidden from screen readers, because the number they show is the text under them.
- **1.4.1, 1.4.11:** squares are filled or hollow, so nothing rests on color, at 3:1 or better in both schemes and visible in forced colors.
- **1.4.10, axe:** clean in light and dark at 320px and 1280px, with every section closed and open, and no sideways page scroll.
- **Nothing lost:** every table remains under "Show the numbers", now with likely ranges.
- **Not covered here:** Review, which has its own addendum below.

## Addendum: Review without charts (December 25, 2026)

Review took the Insights approach. Its two charts and their legends are gone, and so are the findings about them in the table above.

- **axe:** clean in light and dark at 320px, 1280px, and 1920px, with every section closed and open.
- **1.4.10, 1.4.12:** no sideways page scroll at 320px, or with WCAG text spacing, with every section open. Tables scroll inside their own named, focusable box.
- **1.1.1, 1.4.1, 1.4.11:** one square per pick, filled or hollow, hidden from screen readers because the count is the text under it. 3:1 or better in both schemes and visible in forced colors.
- **1.3.1, 2.4.6:** headings run in order down to each pick (group, then game). Verdicts such as "As expected" are words.
- **2.4.4:** each short answer links to its card by the card's own heading.

## Limits of this audit

- **Screen readers.** No screen reader (VoiceOver, NVDA, or JAWS) was run. Names, roles, states, and reading order were verified in the DOM and with axe. A manual pass with VoiceOver on the Mac and NVDA on the PC is recommended, focusing on the Line check flags, the charts' summaries and tables, the pick form, the board's stacked rows on a phone (VoiceOver on iOS especially), and the confidence buttons.
- **Forced colors** were emulated in Chromium, not tested in Windows High Contrast on the PC.
- **Zoom** was tested by viewport width (640px for 200%, 320px for 400%), which matches how CSS lays out a zoomed page, not with a browser's zoom control.
- **Browsers.** All checks ran in Chromium. Safari and Firefox were not tested.
- **Voice control and switch access** were not tested, beyond the keyboard checks above.
