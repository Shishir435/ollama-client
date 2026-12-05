---
title: Frontend Design System
description: Ownership and visual review for extension UI.
---

The extension owns settings and form behavior in shared components above the shadcn/Base UI primitives. Review a preset refresh as a change to the primitives and theme together, since both influence control sizing and contrast.

Visual review should cover the options page at narrow widths and the side panel's composer, messages and loading and error states. Check light and dark themes, keyboard focus, and a locale with long labels. Review settings with edited and invalid values to catch behavior changes when a primitive is updated.
