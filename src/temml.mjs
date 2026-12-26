import temml from 'temml';

// Both the standalone viewer and the sandboxed card render untrusted TeX.
export function renderTex(math, target) {
  temml.render(math.tex, target, {
    displayMode: math.display, trust: false, throwOnError: true, maxSize: [24, 480], maxExpand: 1000,
  });
}
