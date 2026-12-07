export const CONSENT_CSS = `
:root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
body { margin: 0; padding: 2rem 1rem; display: flex; justify-content: center; background: Canvas; color: CanvasText; }
main { width: 100%; max-width: 440px; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); border-radius: 12px; padding: 1.5rem; }
h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
p { margin: 0.5rem 0; line-height: 1.45; }
.muted { opacity: 0.75; font-size: 0.9rem; }
.meta { margin: 1rem 0; padding: 0.75rem; border-radius: 8px; background: color-mix(in srgb, CanvasText 6%, transparent); font-size: 0.875rem; word-break: break-all; }
.warning { margin: 1rem 0; padding: 0.75rem; border-radius: 8px; border: 1px solid #d97706; background: color-mix(in srgb, #d97706 12%, transparent); font-size: 0.875rem; }
fieldset { border: 0; padding: 0; margin: 1rem 0; }
legend { font-weight: 600; margin-bottom: 0.5rem; }
.scope-item { display: flex; gap: 0.6rem; align-items: flex-start; padding: 0.5rem 0; cursor: pointer; }
.scope-item input { margin-top: 0.2rem; }
.scope-item small { display: block; opacity: 0.75; }
.actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
button { flex: 1; padding: 0.65rem 1rem; border-radius: 8px; font: inherit; font-weight: 600; cursor: pointer; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); background: transparent; color: inherit; }
button.primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.85em; }
`;
