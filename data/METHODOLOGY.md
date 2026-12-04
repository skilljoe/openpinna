# Impact Atlas: sourcing rules

The atlas shows three kinds of figure, and every figure carries its kind, period, definition and source:

- **Official record**: read in a primary public record (a city comptroller, controller, law department, police service board or audited municipal report). Only official records appear in the Data page ledger and calculator.
- **Reported figure**: published by a named study or newsroom (for example The Marshall Project's 2021 city survey, CBC News, or the High Rise Financial study via The Epoch Times), linked to that publication.
- **OpenPinna estimate**: the team's directional estimate from compiled public reporting and city-level figures, independently checked by OpenPinna. Estimates stay on the map until an official record replaces or sits beside them.

`atlas-sources.csv` is the ledger. Each row records the figure currently on the site, its current source, the verified figure, its period, its exact definition, the primary document, and a status:

- **verified**: the figure, period and definition were read in the primary document.
- **primary record located; total to compute**: the official data file exists; the total has to be calculated from it.
- **source URL to confirm** / **needs primary record**: no primary record has been confirmed yet.

## Display rules

1. Each marker shows the place's largest figure, styled by its kind (official, reported or estimate). The place's card lists every other figure with its own kind, period and source, so nothing earlier is hidden when a new figure is added.
2. Show the period and definition beside every number. NYC tort settlements, Toronto general liability claims and Chicago civil-rights litigation measure different things and are never added together or ranked against each other.
3. Show currency (USD or CAD) and never convert silently.
4. Label Canadian cities by name (Toronto, Edmonton, Vancouver), never by country code.
5. Frame every figure as the cost of harm to a community, not as a ranking of departments.

## Status at December 4, 2026

Verified: NYPD FY2024 tort settlements ($309.51M) and FY2025 police action claims (over $113M); Chicago CPD 2025 reportable-case payouts ($258.96M, excluding the Watts reversed-conviction cases); Los Angeles police liability payouts FY2019/20 to FY2025/26 ($456.29M, Controller dashboard as read Dec 4, 2026); Philadelphia police-client settlements in calendar 2025 ($54.58M); Washington DC MPD lawsuits closed in 2025 ($2.27M) and claims ($0.51M); Toronto Police Service Board general liability claims 2021-2025 (C$21.59M estimated value) and the 2025 budgeted legal liabilities reserve withdrawal (C$3.34M).

Reported and estimated figures on the atlas: state totals for NY, CA, IL, MD and PA (2009-2023, High Rise Financial study); ten-year city totals for 30 cities from The Marshall Project (Feb 2021); Chicago 2010-2020 (about $528M, The Trace citing The Washington Post); Toronto 1998-2004 (CBC), Edmonton and Vancouver (news reports); OpenPinna estimates for the other 45 states, seven Canadian cities and Chicago's 2025 total including the Watts cases.

Still to source as official records: Edmonton, Vancouver, the seven other Canadian cities, and every U.S. state and city without a verified record.

`client/src/lib/atlas.test.ts` checks that every official figure matches a verified row of this ledger by source URL, that every figure is labelled and sourced, that every value the original map showed is still there, and that each marker shows the place's highest figure.
