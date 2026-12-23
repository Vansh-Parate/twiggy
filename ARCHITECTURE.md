# Architecture decisions

## Phase 0: Working instructions

- **What:** Keep the collaboration rules, chosen stack, and non-negotiable engineering rules in `agents.md`. Use `brief.md` as the product source of truth and `data/twiggy_genie_v1/README.md` as the dataset guide.
- **Why:** These are the paths present in this repository. A short instruction file keeps the rules visible for later phases while the brief remains authoritative.
- **Rejected:** Duplicating all product requirements in `agents.md`, which could drift from the brief; referencing `docs/BRIEF.md` or `data/README.md`, which are absent here.
