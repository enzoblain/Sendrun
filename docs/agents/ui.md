# User interface

Read when your task builds or changes anything a user sees: pages, components, forms, tables, dialogs, copy, styles. The goal is a **conventional, predictable interface**: it looks and behaves like the well-made sites people already know, not like a generated demo.

## Skills to use

**Mandatory, by default, for every UI task.** Load the matching skills with the Skill tool before writing UI code, and follow them. Names are prefixed by their plugin: `vectorlab-ux-skills:<skill>` and `ui-ux-behaves:<skill>`.

| Plugin | Skill | When |
|---|---|---|
| VectorLab UI/UX Skills | `defaults`, `anti-slop` | every UI task, first |
| VectorLab UI/UX Skills | `page-patterns`, `spacing`, `typography`, `surfaces`, `colour-palette` | new pages, layout or visual changes |
| VectorLab UI/UX Skills | `forms`, `errors`, `empty-states`, `loaders`, `labels`, `verbs` | forms, states and copy |
| VectorLab UI/UX Skills | `keyboard`, `icon-buttons`, `motion`, `transitions`, `reduced-motion`, `viewports` | interaction, animation, responsiveness |
| UI/UX Behaves | `ui-ux` plus the one for the component (`ui-ux-form`, `ui-ux-table`, `ui-ux-dialog`, `ui-ux-tabs`, `ui-ux-date`, `ui-ux-chart`, `ui-ux-active` for user actions, `ui-ux-passive` for system feedback) | every screen state the task adds |
| VectorLab UI/UX Skills | `ux-audit` | before opening the pull request |

Only if a plugin is missing from the session's skill list, say so in the PR body and apply the rules below; they are the minimum either way.

## Rules

- **Conventional first.** Use the standard pattern for each thing (top navigation, left-aligned forms with labels above fields, primary action on the right of a dialog, tables for tabular data). Do not invent a layout when a familiar one exists.
- **No AI look.** No purple or rainbow gradients, glassmorphism, glowing borders, decorative blobs, emoji in headings or buttons, oversized hero text with a vague tagline, or a grid of identical feature cards. One accent colour, neutral surfaces, real content.
- **Consistent system.** A small spacing scale (4 or 8 px steps), at most two font sizes per level of hierarchy, one radius, one shadow style. Reuse existing components before adding new ones.
- **Every state.** Each screen handles loading, empty, error, partial and success states; errors say what happened and what to do next, next to the field or action concerned.
- **Copy.** Buttons are verbs that say what happens ("Save changes", not "Submit"); same word for the same thing everywhere; no marketing filler in the product.
- **Accessible.** Semantic HTML, visible focus, full keyboard use, labels on every input and icon button, contrast at least WCAG AA, `prefers-reduced-motion` respected.
- **Responsive.** Works from 360 px wide to desktop without horizontal scroll; touch targets at least 44 px.
- **Honest.** No dark patterns: no pre-checked opt-ins, hidden costs, confirmshaming or fake urgency.

## Before opening the pull request

Give each important screen its browser test (`web/e2e/`, see [the web app guide](../web.md#tests)), and keep its file under 300 lines (`docs/agents/hygiene.md`). Open the changed screens in a browser at mobile and desktop widths, go through each state, run `vectorlab-ux-skills:ux-audit` and fix what it finds, then say in the PR body which UI skills you used and what you checked.
