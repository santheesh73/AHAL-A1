# shadcn/ui primitives

Copied from the shadcn/ui registry, style `new-york-v4`
(`apps/v4/registry/new-york-v4/ui/*.tsx` in github.com/shadcn-ui/ui at commit
`b37b8de86abf8da35698ac8a0249118959330ed6`), because `ui.shadcn.com` is not reachable from the F0
build environment. Changes from upstream: imports point at `@/lib/utils` and `@/components/ui/*`,
`"use client"` removed, `sonner.tsx` reads the theme from `@/lib/theme` instead of `next-themes`,
and `alert.tsx`'s destructive variant uses the `status-error` tokens (upstream `text-destructive/90`
on `bg-card` fails WCAG AA contrast).

Treat these as generated: theme them through tokens in `src/styles/globals.css`; put AHAL
components in `src/components/common/`. They are excluded from lint (see `eslint.config.js`) but
typechecked.
