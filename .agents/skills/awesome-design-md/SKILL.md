---
name: awesome-design-md
description: >-
  Curated design systems reference for AI coding agents based on VoltAgent/awesome-design-md.
  Use when asked to design, style, or restyle web components, pages, or entire applications
  using production-grade brand design systems such as Linear, Vercel, Stripe, Claude, Supabase,
  Apple, Raycast, Resend, Spotify, Uber, or any curated brand. Provides exact color tokens,
  typography scales, elevation, surface hierarchy, and component rules.
---

# Awesome Design Systems (DESIGN.md)

This skill provides comprehensive, production-grade design systems inspired by leading digital products and brands.

## Available Design Systems

All design systems are stored locally in `./references/design-md/<brand>/DESIGN.md`.

Key brands available:
- **Productivity & Developer Tools:** `linear.app`, `vercel`, `cursor`, `warp`, `mintlify`, `sentry`, `posthog`, `raycast`, `hashicorp`
- **Modern AI & Cloud:** `claude`, `supabase`, `elevenlabs`, `cohere`, `replicate`, `minimax`, `ollama`
- **Fintech & Enterprise:** `stripe`, `revolut`, `mercury`, `wise`, `coinbase`, `mastercard`, `sap`, `oracle`
- **Consumer, Media & Lifestyle:** `apple`, `airbnb`, `spotify`, `starbucks`, `nike`, `tesla`, `notion`, `figma`, `framer`

## How to Apply a Design System

1. **Identify the target brand or aesthetic:**
   Read `./references/design-md/<brand>/DESIGN.md` for exact design specifications.
2. **Extract design tokens:**
   - **Colors:** Primary, hover, surface hierarchy (`surface-1` through `surface-4`), ink / text hierarchy, hairline borders, and semantic colors.
   - **Typography:** Font families, display/heading/body scales, line heights, letter spacing, font weights.
   - **Surfaces & Elevation:** Border radius, border widths, background canvas, backdrop filters, box-shadows.
   - **Component Patterns:** Buttons, inputs, cards, tables, badges, and modals.
3. **Implement cleanly:**
   Translate tokens into CSS variables, Tailwind classes, or styling rules consistent with the project's architecture.

