# Proposal

## Why

When two distinct submitted links redirect to the same file, MDM can admit both before seeing the destination and continue both transfers after learning it. Capture this gap and compare how other tools decide whether two links represent the same download before choosing a scope.

## What Changes

This draft records findings for further study. Design, requirements, and implementation scope are open.

### Findings

- MDM checks the URL keys available at admission. When a task learns its final URL from the initial response, it records the URL and continues the transfer without a second duplicate check. The existing redirect admission test covers a final URL already known at admission. It does not cover two admitted links that converge during transfer. See [admission](../../../src/common/url-admission.ts#L218-L249), [transfer startup](../../../src/background/multithreaded-task.ts#L598-L635), and [existing coverage](../../../tests/integration/background-rpc.test.ts#L414-L461).
- [DownThemAll!](https://github.com/downthemall/downthemall/blob/24dcff3627a98c74af4df7e00a3f484d6a8b2f1b/lib/item.ts#L112-L139) deduplicates collected items by URL string and fills missing metadata from duplicates. MDM already extends deduplication to queued tasks and persistent history.
- [Scrapy](https://docs.scrapy.org/en/latest/_modules/scrapy/downloadermiddlewares/redirect.html#RedirectMiddleware) creates a request for the redirect target, which [the scheduler checks for duplicates](https://docs.scrapy.org/en/latest/_modules/scrapy/core/scheduler.html#Scheduler.enqueue_request). MDM may still need an initial request to discover the final URL. A question for study is whether that URL can prevent a second full transfer.
- [JDownloader's Google Drive plugin](https://github.com/mirror/jdownloader/blob/master/src/jd/plugins/hoster/GoogleDrive.java#L163-L170) identifies a file by host and file ID across supported URL forms. This is precedent for a provider-specific rule when a real use case and reliable identity are available.

### Behavior to Preserve

- Keep [PR #19](https://github.com/wl21st/multithreaded-download-manager/pull/19)'s DOM link restoration, but preserve the superseding [PR #22](https://github.com/wl21st/multithreaded-download-manager/pull/22) rule: original submitted URLs and unnormalized effective redirect URLs are used for downloads and retries and stored separately. The default-enabled repeated-query option normalizes duplicate-matching keys on both sides only; its off switch selects raw keys. Preserve query order and non-identical or ordinary ampersand-delimited repeated parameters.
- Keep the final GET as the identity for monitored form downloads so one form can produce distinct files. The existing explicit history override covers deliberate re-downloads in the intended workflow without rewriting the submitted URL.

### Questions for Further Study

- When do two links that converge on the same URL actually deliver the same file, and which cases require treating them separately?
- Which observed duplicates, if any, warrant provider-specific identity? How should a later match appear to the user when both tasks have already been admitted?

## Capabilities

### New Capabilities

None identified.

### Modified Capabilities

- `download-url-admission` is the candidate capability if the study leads to requirements for duplicates discovered after redirects.

## Impact

Potential areas for study are task admission, transfer startup, and the submitted and effective URL fields in download history. Any new identity rule must be comparison-only and must not replace or rewrite a network request or persisted URL. This proposal captures source findings and public implementation comparisons. Live behavior for two concurrently admitted aliases has yet to be verified.
