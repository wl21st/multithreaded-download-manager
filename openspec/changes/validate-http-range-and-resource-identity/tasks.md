# Tasks

## 1. Range validation

- [ ] 1.1 Define range request and response metadata in the shared connection layer. Verify correct, wrong-offset, wrong-total, malformed, truncated, and oversized responses with controlled fixtures.
- [ ] 1.2 Enforce byte admission before writing either backend and verify that split or cancelled requests cannot write into a replacement interval.

## 2. Representation identity and fallback

- [ ] 2.1 Persist strong representation identity alongside resumable state and send conditional range requests. Verify that a matching resume completes and changed identity, redirects to a different effective resource, and full conditional responses leave prior bytes untouched.
- [ ] 2.2 Implement single-response fallback and explicit restart for partial records without a usable identity. Verify new weak or missing-tag downloads, old partial records, and finalization-only retries.
- [ ] 2.3 Run end-to-end range integrity tests against direct storage and the supported legacy path. Verify exact destination bytes for success and no completion for invalid ranges.
