# src/components rules

- Pages share the utilities in `src/styles.css` (`page`, `page-title`, `section-title`, `panel`, `chip`, `seg`, `sample-item`) and `EmptyState` / `PageSkeleton` from `page-bits.tsx` (the router's default pending view); sample items are greyed with `sample-item` (colour), never opacity. Why: one spacing, type, card and chip style on every page, and greyed text keeps AA contrast.
