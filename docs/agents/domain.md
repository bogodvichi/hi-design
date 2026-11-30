# Domain docs

Layout: single-context.

Read root `CONTEXT.md` for shared domain terminology and relevant decisions under `docs/adr/` when exploring or changing that domain. Follow root `AGENTS.md` and applicable directory-level rules for ownership, workflow, and validation.

Retain `CONTEXT.md` as the current glossary during initialization. A future migration to `GLOSSARY.md` requires an explicit decision and must retain one authoritative glossary. The monorepo layout alone does not require separate module glossaries.

Use the glossary's vocabulary. Distinguish proposed requirements from implemented behavior, and surface conflicts with existing project rules or accepted ADRs. Add glossary entries or ADRs when terms or decisions are resolved; missing domain documentation does not block unrelated work.
