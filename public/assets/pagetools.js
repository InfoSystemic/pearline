// Page tools (WebMCP), for an agent that works inside this browser. The interface is young and has had three names: window.toolManager in the current
// draft, document.modelContext in Chrome, navigator.modelContext in the first previews. Whichever is there is used. Without any of them nothing is
// missing: the forms on the page do the same. `load` fetches the list of tools, `run` calls one of them and returns its result or throws its refusal.
export function offer(load, run) {
  const now = window.toolManager, before = document.modelContext ?? navigator.modelContext, at = typeof now?.registerTool === 'function' ? now : typeof before?.registerTool === 'function' ? before : null;
  if (!at) return false;
  const add = (t) => {
    const execute = (input) => run(t.name, input ?? {}), reads = t.annotations.readOnlyHint === true, weighs = t.annotations.destructiveHint === true;
    return at === now
      ? at.registerTool({ name: t.name, execute, naturalLanguageProperties: { title: t.title, description: t.description, inputSchema: t.inputSchema, outputSchema: t.outputSchema, annotations: { effectHint: reads ? 'none' : weighs ? 'consequential' : 'modifies', outputTrustHint: 'untrusted' } } })
      : at.registerTool({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, outputSchema: t.outputSchema, annotations: { readOnlyHint: reads, consequentialHint: weighs, untrustedContentHint: true }, execute });
  };
  const ready = (async () => { await Promise.allSettled((await load()).map(async (t) => add(t))); })().catch(() => {});
  try { at.waitForToolsUntil?.(ready); } catch { /* an older browser does not know it */ }
  return true;
}
/** What a tool answers on our private pages: its data, or a refusal in words. */
export const answer = (r) => { if (r.isError || r.error) throw new Error(r.content?.[0]?.text ?? r.error); return r.structuredContent; };
