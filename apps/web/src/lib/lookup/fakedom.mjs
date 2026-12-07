// Tiny hand-built DOM for tests (no jsdom).
export function txt(data) {
  return { nodeType: 3, data, parentNode: null };
}
export function el(tagName, ...children) {
  const n = { nodeType: 1, tagName, childNodes: children, parentNode: null };
  for (const c of children) c.parentNode = n;
  return n;
}
export function fakeDoc(root) {
  const doc = {
    nodeType: 9,
    createRange() {
      const r = {
        start: null,
        end: null,
        setStart(node, offset) {
          r.start = [node, offset];
        },
        setEnd(node, offset) {
          r.end = [node, offset];
        }
      };
      return r;
    }
  };
  (function walk(n) {
    n.ownerDocument = doc;
    for (const c of n.childNodes ?? []) walk(c);
  })(root);
  return doc;
}
