# Spec Delta

## Purpose

Keep extension commands predictable by validating their destination, sender, and arguments before performing a task or settings action.

## ADDED Requirements

### Requirement: Validate runtime commands before dispatch

Only declared commands from their permitted extension senders SHALL execute. The receiver SHALL validate arguments and return a controlled error for invalid commands.

#### Scenario: An addressed task command has invalid arguments

- **WHEN** a message addressed to the download service contains an unknown command or invalid settings or task arguments
- **THEN** the receiver rejects it without updating task or settings state
