export const note = (key) => () => { globalThis.runs[key]++; };
