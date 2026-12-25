import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import latex from 'highlight.js/lib/languages/latex';
import matlab from 'highlight.js/lib/languages/matlab';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

for (const [id, spec] of Object.entries({ bash, c, cpp, css, diff, javascript, json, latex, matlab, python, rust, sql, typescript, verilog, vhdl, xml, yaml })) {
  hljs.registerLanguage(id, spec);
}

export function colorize(pre, language, code) {
  if (!hljs.getLanguage(language)) return;
  const result = hljs.highlight(code, { language, ignoreIllegals: true });
  // Only the highlighter's escaped span markup is parsed. Preserve the original if any text changes.
  const template = document.createElement('template');
  template.innerHTML = result.value;
  const plain = template.content.textContent ?? [...template.content.childNodes].map(child => child.textContent).join('');
  if (plain !== code) return;
  for (const node of template.content.querySelectorAll('*')) {
    if (node.tagName !== 'SPAN' || node.getAttributeNames().some(key => key !== 'class')) return;
  }
  pre.replaceChildren(template.content);
}
