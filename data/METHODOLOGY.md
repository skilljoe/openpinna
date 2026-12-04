# Impact Atlas: sourcing rules

Every figure shown on the atlas or the Data page must trace to a primary public record: a city comptroller, controller, law department, police service board or audited municipal report. News coverage and third-party studies can be linked as context, never as the source of a figure.

`atlas-sources.csv` is the ledger. Each row records the figure currently on the site, its current source, the verified figure, its period, its exact definition, the primary document, and a status:

- **verified**: the figure, period and definition were read in the primary document.
- **primary record located; total to compute**: the official data file exists; the total has to be calculated from it.
- **source URL to confirm** / **needs primary record**: no primary record has been confirmed yet.

## Display rules

1. Show a number only for verified rows. Every jurisdiction stays on the map. Until its record is sourced, a jurisdiction shows "Official record being compiled" with a link to this method, instead of an estimate.
2. Show the period and definition beside every number. NYC tort settlements, Toronto general liability claims and Chicago civil-rights litigation measure different things and are never added together or ranked against each other.
3. Show currency (USD or CAD) and never convert silently.
4. Label Canadian cities by name (Toronto, Edmonton, Vancouver), never by country code.
5. Frame every figure as the cost of harm to a community, not as a ranking of departments.

## Status at December 4, 2026

Verified: NYPD FY2024 tort settlements ($309.51M) and FY2025 police action claims (over $113M); Chicago CPD 2025 reportable-case payouts ($258.96M, excluding the Watts reversed-conviction cases); Los Angeles police liability payouts FY2019/20 to FY2025/26 ($456.29M, Controller dashboard as read Dec 4, 2026); Philadelphia police-client settlements in calendar 2025 ($54.58M); Washington DC MPD lawsuits closed in 2025 ($2.27M) and claims ($0.51M); Toronto Police Service Board general liability claims 2021-2025 (C$21.59M estimated value) and the 2025 budgeted legal liabilities reserve withdrawal (C$3.34M).

Still to source: Edmonton and Vancouver (news figures only), eight other Canadian cities, and every U.S. state without a verified city record. The atlas shows each of these as "Official record being compiled".

`client/src/lib/atlas.test.ts` checks that every figure the atlas shows matches a verified row of this ledger by source URL.
