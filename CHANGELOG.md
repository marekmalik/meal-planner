# Changelog

Changelog for the `Meal planner` unit (`app` in `.claude/ai-development/release-workflow.json`).
The format follows [Keep a Changelog](https://keepachangelog.com/) and the versioning is SemVer
over the unit's public API. Sections are assembled from the fragments in the unit's fragments
directory by `cut-release app`; nothing is written here by hand.

## [Unreleased]

## [0.1.0] - 2027-01-01

### Added

- The week's main dishes are picked from your own recipes and arrive in one email, with cooking days, send time and recipients of your choice
- The dishes of a week differ in meat and sauce, and a recipe does not come back before its pause ends. With a Gemini key an AI picks the most varied of the allowed weeks
- Each dish in the email has a button that swaps it for another one and a button that puts its ingredients into the Rohlík cart
- Claude can show and change the plan, request the next meals, record what was really cooked and shop at Rohlík
- Claude can add, check and correct recipes. Every change is a pull request in your recipe repository
- The same tasks work from the command line with `npm run mp`
