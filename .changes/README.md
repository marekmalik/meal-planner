# Changelog fragments

One file per noteworthy change, written the moment the change lands. A release assembles the
fragments for its unit into a version section in that unit's changelog and deletes them in the
release commit.

## Why fragments instead of writing the changelog directly

Writing the changelog at release time means reconstructing what changed from commits nobody is
going to re-read. The result is a commit dump, which is the one thing a changelog exists not to
be: a commit documents a step in the source's evolution, an entry documents the noteworthy
difference to somebody using the thing, and those are rarely the same sentence.

A fragment costs two lines while the change is still in front of you, and it survives a squash
merge because the intent lives in a committed file rather than in a commit header that gets
rewritten.

## Directories

One directory per release unit, as `.claude/ai-development/release-workflow.json` declares them:

- `.changes/` — for a change matching **

The path you changed decides which directory the fragment goes in. A change that touches two
units gets two fragments, one in each directory, each written for that unit's audience.

## The format

A fragment is a Markdown file with frontmatter carrying one category, and a body of one or two
sentences.

```markdown
---
type: fixed
---
The page title no longer carries a typo
```

`type: changed` may also carry `breaking: true` — the only key besides `type` that anything
reads, and the only one that can raise a release to MAJOR:

```markdown
---
type: changed
breaking: true
---
Reading a config now needs the file to name its unit, where the unit used to be guessed
```

## Categories, and the bump each implies

Exactly six, from Keep a Changelog. The set is closed on purpose — a seventh category is one
nobody can map to a version bump.

| `type` | Use it for | While the unit is `1.x` | While it is `0.x` |
|---|---|---|---|
| `added` | A capability that did not exist | MINOR | MINOR |
| `changed` | Existing behaviour works differently | MINOR (MAJOR with `breaking: true`) | MINOR |
| `deprecated` | Still works, will go — say when | MINOR | MINOR |
| `removed` | Gone. Say what to use instead | MAJOR | MINOR |
| `fixed` | Something broken now works | PATCH | PATCH |
| `security` | A vulnerability is closed | PATCH | PATCH |

Under `0.x` a break still lands as MINOR, because `0.x` promises nothing — which is exactly why
it owes a loud note in the entry rather than a silent minor.

## What gets a fragment

Skip it for an internal refactor with no behaviour change, a test-only change, a CI change, and
anything the unit's audience could not notice.

Do not skip a change to the tooling a unit ships. Where the tooling *is* the product, "it's only
tooling" is how a release history stops describing the thing people actually use.

## How to write the body

Impact first, mechanism never. Imperative mood, sentence case, no trailing period. Name things
by their visible label — the command you type, the page you open. No file paths, no function
names. One change per fragment: two unrelated changes in one file cannot be sorted into two
categories at release time.

## File naming

`<short-kebab-name>.md`. Never published, so it only has to be unique and recognisable in a
diff.

## Who writes them

`write-changelog-fragment` writes the fragments a session's changes call for, and
`cut-release <unit>` assembles them into the unit's changelog. Neither is a
prerequisite for the other: a fragment written by hand in this format assembles exactly the
same, and a fragment is worth more written badly today than perfectly at release time.
