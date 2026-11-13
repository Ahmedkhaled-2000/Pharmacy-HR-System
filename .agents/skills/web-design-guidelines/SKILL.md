---
name: web-design-guidelines
description: Review UI code for Web Interface Guidelines compliance. Use when asked to "review my UI", "check accessibility", "audit design", "review UX", or "check my site against best practices".
metadata:
  author: vercel
  version: "1.0.0"
argument-hint: <file-or-pattern>
---

# Web Interface Guidelines

Review files for compliance with Web Interface Guidelines.

## How It Works

1. Read the local guidelines from `./references/command.md` (or fetch fresh rules from the source URL below)
2. Read the specified files (or prompt user for files/pattern)
3. Check against all rules in the guidelines:
   - **Accessibility (a11y):** Icon buttons need `aria-label`, form controls need labels, semantic HTML, `alt` tags, heading hierarchy.
   - **Focus States:** Visible `:focus-visible:ring-*`, never unstyled `outline-none`.
   - **Forms:** `autocomplete`, appropriate `type` and `inputmode`, no paste blocking, inline validation errors.
   - **Animation & Motion:** Respect `prefers-reduced-motion`, keep animations snappy (<300ms).
   - **Performance & Layout:** Responsive viewport styling, layout shift prevention, touch targets >= 44x44px.
4. Output findings in the terse `file:line` format with high signal-to-noise.

## Guidelines Source

- Local rules: [command.md](./references/command.md)
- Remote URL:
```
https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md
```

## Usage

When a user provides a file or pattern argument:
1. Load rules from `./references/command.md` or fetch from the source URL.
2. Read the specified files.
3. Apply all rules from the guidelines.
4. Output findings using the terse `file:line: description` format.

If no files are specified, ask the user which files to review.
