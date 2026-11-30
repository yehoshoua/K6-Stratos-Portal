## ADDED Requirements

### Requirement: Two-page authoring flow
The system SHALL present test creation as exactly two top-level pages: configuration and review. The configuration page SHALL expose all applicable template, target, load, chaos, AWS action, execution, resource, scheduling, environment-variable, and payload options without requiring another top-level wizard page.

#### Scenario: Configure a complete test
- **WHEN** a user opens the test wizard and selects a supported authoring mode
- **THEN** the system displays all applicable configuration sections on the configuration page and allows the user to continue to review after valid values are supplied

#### Scenario: Navigate back from review
- **WHEN** a user returns from review to configuration
- **THEN** the system preserves every previously entered option, environment variable, payload, and script override

### Requirement: Complete review summary
The review page SHALL display the resolved target, execution kind, schedule, load and chaos behavior, resources, ServiceAccount, environment-variable names and value sources, payload metadata, and final JavaScript before launch. Secret values MUST be masked and MUST NOT be included in browser-visible summary data.

#### Scenario: Review all resolved settings
- **WHEN** a valid draft enters review
- **THEN** the system shows the effective values that will be submitted, including defaults and overrides, grouped into navigable summary sections

#### Scenario: Correct a reviewed setting
- **WHEN** a user activates an edit action from a review section
- **THEN** the system returns to and focuses the corresponding configuration section without losing the draft

### Requirement: Editable final JavaScript
The review page SHALL provide an editable JavaScript editor whose content is the exact script submitted for execution. User edits SHALL survive navigation between the two pages and SHALL only be replaced after an explicit regeneration action.

#### Scenario: Edit generated JavaScript
- **WHEN** a user changes the JavaScript in review and navigates to configuration and back
- **THEN** the system restores the edited JavaScript and marks it as a user override

#### Scenario: Configuration changes after script edit
- **WHEN** configuration changes make a user-edited script stale
- **THEN** the system preserves the script, displays a stale-script warning, and offers an explicit confirmed regeneration action

#### Scenario: Launch with edited JavaScript
- **WHEN** a user launches a valid test with a JavaScript override
- **THEN** the submitted `scriptContent` exactly matches the visible editor content

### Requirement: Cross-field validation and launch readiness
The system SHALL validate the entire draft before entering review and again before launch. Validation errors SHALL identify the owning configuration section and SHALL prevent resource creation.

#### Scenario: Invalid configuration before review
- **WHEN** any required field or cross-field constraint is invalid
- **THEN** the system remains on configuration, identifies the first invalid section, and displays localized field-level errors

#### Scenario: Edited script introduces an environment variable
- **WHEN** the final JavaScript references an environment variable without a configured value or value source
- **THEN** the system blocks launch and directs the user to the missing environment-variable entry

#### Scenario: Valid launch
- **WHEN** the complete draft, final script, Guardian preflight, and payload preflight are valid
- **THEN** the system enables launch and submits one normalized request

### Requirement: Accessible and localized wizard
The two pages SHALL support keyboard navigation, visible focus, responsive layouts, light and dark themes, LTR and RTL direction, and localized user-facing messages in every supported locale.

#### Scenario: Keyboard page transition
- **WHEN** a keyboard user moves from configuration to review or back
- **THEN** focus moves to the destination page heading and the current page is announced through accessible step semantics

#### Scenario: Supported locale
- **WHEN** the wizard is opened in any registered locale
- **THEN** all new labels, errors, warnings, and actions render from the localization dictionaries with the correct text direction

### Requirement: Existing test compatibility
The redesigned wizard SHALL continue to create existing guided, combined, manual, scheduled, Job, and TestRun configurations that do not use payloads without requiring schema changes from the user.

#### Scenario: Existing template without payloads
- **WHEN** a user selects an existing template and makes no payload changes
- **THEN** the normalized launch request preserves the template's current script, environment, resource, and execution behavior

