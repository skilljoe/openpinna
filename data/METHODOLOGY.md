# Impact Atlas: sourcing rules

Every figure shown on the atlas or the Data page must trace to a primary public record: a city comptroller, controller, law department, police service board or audited municipal report. News coverage and third-party studies can be linked as context, never as the source of a figure.

`atlas-sources.csv` is the ledger. Each row records the figure currently on the site, its current source, the verified figure, its period, its exact definition, the primary document, and a status:

- **verified**: the figure, period and definition were read in the primary document.
- **primary record located; total to compute**: the official data file exists; the total has to be calculated from it.
- **source URL to confirm** / **needs primary record**: no primary record has been confirmed yet.

## Display rules

1. Show a number only for verified rows. Every jurisdiction stays on the map. Until its record is sourced, a jurisdiction shows "Primary record being compiled" with a link to this method, instead of an estimate.
2. Show the period and definition beside every number. NYC tort settlements, Toronto general liability claims and Chicago civil-rights litigation measure different things and are never added together or ranked against each other.
3. Show currency (USD or CAD) and never convert silently.
4. Label Canadian cities by name (Toronto, Edmonton, Vancouver), never by country code.
5. Frame every figure as the cost of harm to a community, not as a ranking of departments.

## Status at December 4, 2026

Verified: NYPD FY2024 tort settlements ($309.51M), NYPD FY2025 police action claims (over $113M), Toronto Police Service Board general liability claims 2021-2025 ($21.59M estimated value).

Located, to compute: Washington DC (MPD CY2025 spreadsheet), Philadelphia (Law Department quarterly files). Both are XLSX files that need to be downloaded and summed.

Still to source: Chicago 2025 (report not yet posted), Los Angeles, Edmonton, Vancouver, 45 U.S. states and 7 Canadian cities that currently show estimates.
