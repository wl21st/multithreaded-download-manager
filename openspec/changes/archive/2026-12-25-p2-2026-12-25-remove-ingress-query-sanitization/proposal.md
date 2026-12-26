# Proposal

## Why

Two requirements in `download-url-admission` contradict each other:

- `Sanitize invalid repeated-question-mark query suffixes before admission` (from #19) says the manager collapses repeated query suffixes "before admission, download, and history storage."
- `Preserve the original incoming URL in both queue and history DB` (from #22) says admission, monitoring, and task editing "SHALL NOT rewrite the incoming URL," and downloads use the original URL.

#22 is the intended behavior and is on `master`. Its proposal removed ingress rewriting on purpose. Its delta only ADDED its requirements, so #19's requirement stayed in the main spec. The option-click smoke test was written against #19 and fails under #22.

## What Changes

- Remove the #19 requirement from the main spec.
- Keep the "disable normalization in General options" control as its own requirement. #22 states the disabled behavior but not the control, and the setting still exists.
- No code change. The code already follows #22: the download and the stored `url` keep the incoming URL, and deduplication compares normalized keys.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `download-url-admission`: removes the ingress sanitization requirement, and adds a requirement that repeated-query normalization can be turned off in General options.

## Impact

- `openspec/specs/download-url-admission/spec.md` after archive.
- No source or test change in this change. The option-click smoke expectation was already updated to the incoming URL in this branch.
