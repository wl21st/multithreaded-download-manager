# Design

## Context

See proposal.md. #22 (`c14858f`, merged to `master`) changed the behavior from collapsing URLs at admission to matching on normalized keys. Its spec delta did not remove #19's requirement, so the main spec contradicts itself.

## Decisions

**Remove the old requirement; keep the control as a separate requirement.** The General options toggle still exists and is used for matching, but #22 does not state it as a requirement. Splitting it out keeps the control specified without the rewrite language.
- Alternative: MODIFY #22's requirement to add the control. Rejected: the #22 requirement is about incoming URL preservation, and the control is a separate concern.

**No code change.** The code was checked against #22: `getURLMatchingKey` returns the raw key by default and the normalized key only when `normalizeRepeatedQuery` is set. History rows store the raw `url` and `urlKey`, plus a `normalizedUrlKey` used for matching.

## Risks / Trade-offs

- [Existing stored URLs collapsed by #19] → Normalized keys already match them, so no data change is needed.

## Migration Plan

No migration. Archive syncs the main spec.
