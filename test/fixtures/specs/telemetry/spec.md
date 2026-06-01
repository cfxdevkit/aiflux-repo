# Telemetry Spec

## Purpose
Telemetry capability (not yet implemented) — used to exercise violation detection.

## Requirements

### Requirement: Telemetry package exists
The repository SHALL provide the `@sample/telemetry` package and a `docs/telemetry.md` guide.

#### Scenario: Telemetry emits events
- **WHEN** an action completes
- **THEN** `@sample/telemetry` records an event
