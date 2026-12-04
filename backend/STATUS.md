# Status of this backend

This FastAPI service was the first design for the Evidence System. The Manus export
that brought it into this repository included its tests, migrations and Docker setup,
but not the `app/` package itself, so it cannot run from here yet.

The live design is now Supabase (Auth with required two-step sign-in, row-level
security per organization, hash-chained custody events): see `supabase/` and
`client/src/lib/evidenceApi.ts`. If the `app/` source is recovered, it can be compared
against that design before deciding whether any part of it should come back.

`docker-compose.yml` uses local-only development credentials. Never reuse them anywhere.
