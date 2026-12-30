# Spec Delta

## ADDED Requirements

### Requirement: Keep the saved limits when a limit save fails
A limit edit MUST take effect only after it is saved. If saving a global limit or a host rule fails, the manager MUST keep the previously saved limits in effect, MUST NOT retain the failed edit for later saves, and MUST show the failure next to the field the user changed.

#### Scenario: Global limit save fails
- **WHEN** the user changes the global limit and the save fails
- **THEN** the previously saved global limit remains in effect
- **AND** the limit field shows the failure and the previously saved value

#### Scenario: Host rule save fails and a later edit succeeds
- **WHEN** the user adds a host rule and the save fails, and the user then adds a different host rule that saves successfully
- **THEN** the stored rules contain only the successfully saved rule
- **AND** the failed rule is not shown as saved

#### Scenario: Host rule edit or removal fails
- **WHEN** a host rule edit or removal fails to save
- **THEN** the rule list shows the rules as last saved
- **AND** the failure is shown next to the affected row
