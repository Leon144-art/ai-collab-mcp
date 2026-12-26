// Shared browser modules run in a single, already localized document.
export const ui = (zh, en) => globalThis.document?.documentElement?.lang === 'en' ? en : zh;
