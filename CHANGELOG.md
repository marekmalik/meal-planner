# Changelog

Changelog for the `Meal planner` unit (`app` in `.claude/ai-development/release-workflow.json`).
The format follows [Keep a Changelog](https://keepachangelog.com/) and the versioning is SemVer
over the unit's public API. Sections are assembled from the fragments in the unit's fragments
directory by `cut-release app`; nothing is written here by hand.

## [Unreleased]

## [0.4.0] - 2027-01-02

### Added

- Keep one list of what you always have at home in `_spiz.md` in the recipe folder. New recipes are marked by it, and Claude can show and change it. Without the file nothing changes
- Add what is left after cooking to the pantry list from the weekly email. It offers bought ingredients that keep for months, and a page adds them one by one or all at once

### Changed

- Skip everything that is on the pantry list when you tap a cart button, even if the recipe does not mark it yet
- A whole piece named without a number in a new recipe, such as "citron", goes to its shopping list as one piece

### Fixed

- Buy an ingredient once when recipes name it in a different word order or form, for example "hovězí mleté maso" and "mleté hovězí maso" or "citron" and "citrony", and when a recipe gives no amount for it

## [0.3.0] - 2027-01-02

### Added

- Meatless dishes built on cheese have their own protein, `syr`, so they no longer count as the same protein as vegetable dishes
- Get the plan a few meals at a time, for example always for the next two meals. Each email comes the chosen number of days before its first meal and its cart button adds only its own meals. Ask Claude for it or use `mp schedule set --meals-per-email`
- Warn at the top of a new recipe about anything that has to be prepared beforehand, such as baked pumpkin or cooked chickpeas
- Sort recipes into 11 categories, with breakfasts, snacks, side dishes, desserts, baking, holiday dishes and preserves on their own, and plan meals from any of them

### Changed

- Plan main dishes with any protein, including meatless ones, and store only the proteins your household leaves out. If you never changed the original meat and fish list, meatless dishes now join the plan. Ask Claude to leave a protein out, or use `mp schedule set --exclude-proteins`
- Start the preparation part of a new recipe straight with the checklist, without an introductory sentence
- Read the weekly email and the pages behind its buttons more easily, with larger text, narrower margins, stronger contrast and no emoji, in light and dark mode and on any screen size
- Start a new installation with a main dish every day and the email three days before the first meal. Set how many days ahead the email comes by telling Claude or with `mp schedule set --send-before`. Households that already use the app keep their days and the time of their email

## [0.2.0] - 2027-01-01

### Added

- Plan any number of meals a week, up to four a day, from main dishes, soups, breakfasts and snacks, salads and drinks. Tell Claude what you want or use `schedule set --meals`. Plans that are already set up stay as they are
- The email can go out on any day. When that day is not before the first meal of the week, the email plans the next week
- You can choose the days for new recipes, the time limit for weekday dishes, and a note about your household for the AI that picks the week
- When a day has more meals, the email and Claude can swap, shop for or correct just one of them

### Changed

- A copy you host yourself needs `supabase db push` before it can plan more than one main dish a day

### Fixed

- A week no longer fails when there are too few recipes. A dish repeats within the week instead, and Claude warns you when you set up such a week
- The button that shops for the whole week no longer says "both" when the week has one or three dishes

## [0.1.0] - 2027-01-01

### Added

- The week's main dishes are picked from your own recipes and arrive in one email, with cooking days, send time and recipients of your choice
- The dishes of a week differ in meat and sauce, and a recipe does not come back before its pause ends. With a Gemini key an AI picks the most varied of the allowed weeks
- Each dish in the email has a button that swaps it for another one and a button that puts its ingredients into the Rohlík cart
- Claude can show and change the plan, request the next meals, record what was really cooked and shop at Rohlík
- Claude can add, check and correct recipes. Every change is a pull request in your recipe repository
- The same tasks work from the command line with `npm run mp`
