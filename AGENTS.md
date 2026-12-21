# Agent guide — CircleWave

Client-only Vite + React 19 + TS + Tailwind v4 app. Upload image -> trace to closed path -> Fourier epicycles animation -> watermarked video export. Deployed at circlewave.aibuildspace.com (Vercel, static).

## Source of truth
- GitHub issues + PRs. Epic = issue #1. Each work item has its own issue; one branch + one PR per issue, PR body says `Closes #N`.
- `src/lib/types.ts` is the shared contract. Do NOT change it in a module PR; if you must, explain in PR body under "Contract change".

## Ownership (stay inside your dirs)
- trace: `src/lib/trace/**`
- fourier: `src/lib/fourier/**`
- render + export: `src/lib/render/**`, `src/lib/export/**`
- UI: `src/App.tsx`, `src/components/**`, `src/lib/storage/**`, `src/index.css`, `index.html`, `public/**`
- integrator: `src/lib/types.ts`, `src/lib/timeline.ts`, `src/lib/fixtures.ts`, config files

## Rules
- pnpm only. Never npm/yarn. Add deps only if needed; say why in PR.
- Before PR: `pnpm typecheck && pnpm test && pnpm build` must pass.
- Tests: Vitest, `src/**/*.test.ts`, node env (no DOM). Keep pure logic testable without canvas.
- Images never leave the browser. No network calls with user data. No analytics.
- Use `src/lib/fixtures.ts` `fixturePath()` to work before other modules land.
- Timeline semantics come only from `src/lib/timeline.ts` (`frameAt`, `chimeTimes`).
- Concise commit messages. Never commit `.env`.
