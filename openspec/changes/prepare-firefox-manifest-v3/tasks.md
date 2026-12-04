# Tasks

## 1. Event-page entry points

- [ ] 1.1 Replace inline background menu callbacks with stable IDs and top-level dispatch. Verify selected-link and toolbar menu actions after a non-persistent background unload and one menu entry per action after restart.
- [ ] 1.2 Register browser wake-up listeners at startup and gate their handlers on the loaded settings and granted access. Verify monitor and import behavior after idle unload with their features enabled and disabled.

## 2. Candidate manifest and browser verification

- [ ] 2.1 Produce an explicit Firefox MV3 test build with the document background, action API and menu contexts, applicable host permissions, and response-filter permission when used. Verify the generated candidate with manifest lint and a Firefox temporary install.
- [ ] 2.2 Verify popup, sidebar, menu, link scanning, and download interception in the candidate on Release and ESR using the shared browser smoke runner.
- [ ] 2.3 Verify interrupted download, resume, save, and completed-file behavior after idle unload and full restart using the existing engine work. Record the failing cases if verification fails and retain MV2 as the shipping target.
- [ ] 2.4 After the candidate passes the release checks, make MV3 the shipping manifest and verify upgrade behavior for the confirmed add-on identity on Release and ESR.
