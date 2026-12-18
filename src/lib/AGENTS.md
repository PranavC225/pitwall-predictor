# src/lib rules

- Results: `POST /api/admin/results` (`src/lib/results.server.ts`, contract `docs/results-ingest.md`, `INGEST_TOKEN`) and the admin form (`saveResult`) share `results-core.ts` validation and the `ingest_results` database function, then `runPredict(id, { laterScored: true })`; only the form's `reducedPoints` relaxes the points rule. Why: one path decides what a stored result may be.
- The line-up is `drivers` without `is_reserve`; reserves are added only by `store_reserves` inside an ingest transaction; the shared rule is `src/lib/lineup-core.ts`. Why: a stand-in never changes the line-up.
- `championshipOrder` reads stored points (`results` plus `sprint_results`), never a points table. Why: sprints and reduced-points races count as scored.
- Driver pages are `/driver/<code>` (any case) and team pages `/team/<teamSlug(teams.name)>` (`src/lib/format.ts`); link names with `DriverLink` and `TeamLink` (`src/components/entity-links.tsx`), and both pages render `DriverProfile` from `preSeasonOddsQuery`. Why: teams have no slug column, and one component keeps the two pages the same.
