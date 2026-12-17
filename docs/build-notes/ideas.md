# OpenPinna Design Direction

## Three stylistic approaches

### Theme Name: Civic Signal Editorial
Very brief intro: A high-contrast public-interest editorial system that treats evidence like a readable story: generous whitespace, crisp typography, restrained color, and maps as the visual anchor.
Probability: 0.07

### Theme Name: Field Notes Atlas
Very brief intro: A tactile research-journal aesthetic with paper-like surfaces, documentary captions, measured annotation, and quiet map overlays that make the work feel grounded and human.
Probability: 0.03

### Theme Name: Trust Interface
Very brief intro: A calm institutional interface with cool neutrals, translucent panels, and precise status language designed to communicate security without feeling militarized or opaque.
Probability: 0.08

## Chosen approach: Civic Signal Editorial

### Design Movement
Contemporary editorial design blended with civic-tech information design and a restrained Swiss grid.

### Core Principles
1. **Evidence before assertion.** Every number gets a timeframe, currency, source, or confidence cue.
2. **Editorial hierarchy.** Headlines carry a clear point of view, while labels, captions, and metadata make the story verifiable.
3. **Open movement.** Layouts use split compositions, wide margins, and asymmetric alignment rather than boxed dashboard repetition.
4. **Calm urgency.** Use OpenPinna’s pink-to-violet brand gradient as a precise signal accent, not as an all-over effect.

### Color Philosophy
The base is ink, paper, and fog: near-black text, warm-white surfaces, and pale blue-gray sections that make data feel legible and serious. The signature pink-to-violet gradient is reserved for action, selected map markers, and evidence highlights. Canada markers use magenta; U.S. markers use a green intensity scale so geography and data status remain distinct.

### Layout Paradigm
Use an editorial split-rail: narrative copy occupies a narrow left column while evidence, maps, and action cards occupy a larger right field. Sections should open with a left-edge kicker and avoid stacking every block in a centered card grid.

### Signature Elements
1. A thin gradient rule that shifts from OpenPinna pink to violet at key section breaks.
2. Source/timeframe chips that sit directly beside maps and statistics.
3. A persistent “evidence system” access lane that feels like a separate secure workspace.

### Interaction Philosophy
Interactions should disclose context rather than decorate. Clicking a map marker reveals amount, currency, timeframe, source, and confidence. External video links open clearly in a new tab. Form submission explains where the message goes and warns against sending sensitive case evidence.

### Animation
Use short 160–240ms ease-out transitions for buttons, map detail panels, and navigation. Allow markers and stat cards to fade up in a staggered editorial rhythm, but respect `prefers-reduced-motion`. Never animate essential information or create a moving background that competes with the map.

### Typography System
Use **Source Serif 4** for headlines and **Inter** for labels, buttons and body copy (changed from Space Grotesk and Source Sans 3 in December 2026). Headlines use a regular weight and light negative tracking; metadata is 11–13px uppercase with modest letter spacing; body text stays between 16–20px for comfortable reading.

### Brand Essence
OpenPinna makes the cost and context of police misconduct visible so communities and departments can act on evidence, not assumptions. Personality: **clear, accountable, humane**.

### Brand Voice
Headlines are direct and consequential. CTAs are specific and low-pressure. Microcopy explains provenance, limitations, and next steps instead of using generic reassurance.

Example lines:
- “Follow the money. Read the context.”
- “Send a standard inquiry — never upload case evidence here.”

### Wordmark & Logo
Use the supplied OpenPinna wordmark with its abstract ear/pinna mark and pink-to-violet gradient. Keep the wordmark on light surfaces with generous clear space; use the symbol alone for compact contexts only when it remains legible.

### Signature Brand Color
**Pinna Violet — #5B3BC4**, paired with **Signal Pink — #D84A9B** as the ownable gradient accent.

## Style Decisions
- Keep the public site light, editorial, and data-forward.
- Treat every Canadian value as an estimate or reported figure with a visible qualifier.
- Keep the Evidence Portal visually separate from the public storytelling layer.
- Never use fabricated testimonials, reviews, or claims as social proof.
