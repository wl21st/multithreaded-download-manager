# Tasks

## 1. Firefox desktop baseline

- [ ] 1.1 Set the tested desktop minimum in the generated manifest and README, document Android coverage separately, and verify the packaged manifest and a smoke run on Firefox 153 ESR and current Firefox Release.
- [ ] 1.2 Update Firefox WebExtension declarations to support the APIs used by this change, and verify `npm run typecheck` and `npm run build`.

## 2. Page scanning and UI entry points

- [ ] 2.1 Move link and media discovery to packaged Scripting API calls and verify selected links, mixed-access frames, eligible blank frames, restricted pages, and empty results in Firefox.
- [ ] 2.2 Remove the popup clipboard probe dependency, resize injection, and Firefox 68 custom-element workaround. Verify popup, tab, window, sidebar, and edit dialog behavior with clipboard access unavailable.
- [ ] 2.3 Review remaining references to the process probe and Blob polyfill after the existing storage transition. Remove unused compatibility code when the last caller is gone and verify that any still-required legacy path stays covered by the existing storage work.
