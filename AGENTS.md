# Project rules

## Releases and changelog

Units, paths, tag prefixes, version locations, gates and post-release commands live in
`.claude/ai-development/release-workflow.json` — read the current numbers from the state rather
than trusting one written down anywhere, because they move whenever anything lands. A change to a
unit gets a changelog fragment in that unit's fragments directory the moment it lands, not at
release time (`write-changelog-fragment`). `cut-release <unit>` is the only sanctioned way to move
a version number — never hand-edit a version file. Status: `report-release-status`; the bump
policy and what counts as a public surface: `decide-version-bump`.

Never wait to be told to write a fragment or to cut a release. The hooks make that impossible to
postpone; the skills say how. Two things are confirmed and nothing else: the push that publishes a
release tag, and a fragment that declares a MAJOR break.
