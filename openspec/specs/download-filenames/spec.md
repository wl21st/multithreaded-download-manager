# download-filenames Specification

## Purpose

Preserve downloaded filename fidelity across supported scripts while making final export safe, diagnosable, and recoverable without downloading completed payloads again.

## Requirements

### Requirement: Source-aware Unicode decoding
The system SHALL retain original decoded names and their source and encoding separately from export paths. It MUST preserve already decoded Unicode, decode byte encodings strictly, and never silently discard non-byte characters or accept replacement-filled decoding as successful fidelity.

#### Scenario: Multilingual and legacy names
- **WHEN** a name contains CJK, supplementary ideographs, combining marks, decomposed Hangul, fullwidth punctuation, or internal ideographic spaces
- **THEN** valid Unicode remains unchanged without transliteration, script conversion, or compatibility normalization
- **AND** declared UTF-8 or supported configured GB18030/GBK, Big5, Shift_JIS, and EUC-KR bytes decode strictly

### Requirement: Robust header parameter selection
The system SHALL parse quoted escapes and parameters independently of order and unknown fields. A successfully decoded nonempty filename* MUST take priority; invalid extended values MUST NOT replace a usable filename. Percent decoding MUST occur at most once per encoded source.

#### Scenario: Extended value and quoted parameters
- **WHEN** filename* follows unknown parameters or filename contains escaped quotes or semicolons
- **THEN** the correct name is selected and quoted escapes are resolved

#### Scenario: Malformed extended value
- **WHEN** filename* has an unsupported encoding, malformed escapes, or invalid bytes
- **THEN** a usable filename remains selected, with literal percent sequences never reinterpreted as separators later

### Requirement: Backend-aware component validation
The system SHALL preserve compatible Unicode and repair only backend-incompatible characters, controls, formatting, separators, reserved names, and unsafe path components. Only explicit template path structure MAY create subfolders; server names and decoded path segments MUST NOT inject them.

#### Scenario: Minimal repair
- **WHEN** a filename includes hidden formatting, controls, traversal, reserved device names, extension whitespace, or incompatible punctuation
- **THEN** the incompatible portion is repaired and other Unicode remains intact
- **AND** intentional template subfolders remain relative and confined

### Requirement: Length and collision safety
The system SHALL bound export components and relative paths in the active backend's units, reserve suffix headroom, preserve a usable extension, and avoid splitting Unicode grapheme sequences. It MUST preserve normalization distinctions and request collision-safe browser saves.

#### Scenario: Long multibyte name
- **WHEN** a multilingual name exceeds the export limit
- **THEN** truncation retains complete Unicode sequences and a safe extension, uses a stable discriminator, and leaves space for collision and partial-file suffixes

### Requirement: Bounded naming fallback
The system SHALL use a valid Unicode candidate before minimal repair and ASCII fallback. A usable ASCII candidate or deterministic download-<task-id> MAY be used only for a meaningless candidate or a classified filename rejection that survives repair. Automatic attempts MUST be bounded and naming recovery MUST NOT change destination policy or create another staging copy.

#### Scenario: Persistent filename rejection
- **WHEN** the backend rejects a repaired Unicode name specifically because of its filename
- **THEN** at most one safe fallback follows the initial and distinct repaired candidates, preserving the original name and explaining the attempt

#### Scenario: Operational save failures
- **WHEN** cancellation, disk-full, permission, unavailable-drive, or unclassified errors occur
- **THEN** no automatic filename fallback occurs

### Requirement: Retained-content finalization
The system SHALL retain completed payload bytes after final-save failure, including non-resumable and unknown-length transfers. Editing a name and starting again MUST retry finalization without a payload request. Concurrent starts MUST share one finalization; reset and remove MUST explicitly invalidate retained content.

#### Scenario: Rename and retry
- **WHEN** a completed transfer fails to save and the user edits its name and presses Start, including after task reload
- **THEN** the same retained payload is saved without another HTTP payload request
- **AND** duplicate starts do not export duplicate files

### Requirement: Actionable private diagnostics
Filename errors SHALL identify the save stage, escaped rejected components and relevant code points, source, encoding, backend, and attempted repair. Diagnostics MUST exclude full request URLs and credentials, explain fallback, and tell the user how to edit and retry retained bytes.

#### Scenario: Naming failure details
- **WHEN** final export rejects a name
- **THEN** the user receives a filename-specific error and escaped diagnostic details sufficient to identify hidden characters without exposing request credentials

### Requirement: Localization remains independent
The system SHALL use available translations before English fallback, retain default_locale en, and supply English and existing Chinese-catalog translations for new save diagnostics with matching placeholders.

#### Scenario: Partial locale
- **WHEN** a selected locale lacks a message
- **THEN** the browser supplies its English default while existing CJK translations and downloaded Unicode names remain unchanged
