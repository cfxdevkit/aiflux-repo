# Core Package Spec

## Purpose
The core package provides shared primitives.

## Requirements

### Requirement: Core package exists and builds
The repository SHALL provide the `@sample/core` package exposing a `.` export, with a `build` script.

#### Scenario: Package is published
- **WHEN** the workspace is built
- **THEN** `@sample/core` produces `dist/index.js`

### Requirement: Core has tests
The `@sample/core` package SHALL include a `test` script and at least one test file.

#### Scenario: Tests run
- **WHEN** `test` is invoked
- **THEN** the suite passes
