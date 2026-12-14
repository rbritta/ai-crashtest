'use strict';
// The HTML report shows an answer as the agent wrote it, which is what the checks read. This reads the
// markdown of an answer for the page's formatted view. It returns a tree of plain objects ({ t: tag,
// a: attributes, c: children } or a string) that the page builds with createElement and text nodes, so
// nothing in an answer becomes HTML. What formatting would hide stays in sight: a link shows its address,
// an image is named with its address and not loaded, and raw HTML, a comment included, shows as text.
// Each line break is kept, as a chat shows it. The page runs this function's own source: it uses nothing
// from outside it.

function mdTree(text) {
  const inline = (s) => {
    const out = [];
    const re = /`([^`]+)`|!\[([^\]]*)\]\(([^)\s]*)[^)]*\)|\[([^\]]+)\]\(([^)\s]*)[^)]*\)|\*\*(?=\S)(.+?)\*\*|~~(?=\S)(.+?)~~|\*(?=[^*\s])([^*]+?)\*/g;
    let last = 0;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      if (m[1] !== undefined) out.push({ t: 'code', c: [m[1]] });
      else if (m[3] !== undefined) out.push({ t: 'span', a: { class: 'md-url' }, c: [`[image${m[2] ? ': ' + m[2] : ''}] (${m[3]})`] });
      else if (m[5] !== undefined) {
        out.push({ t: 'span', a: { class: 'md-link' }, c: inline(m[4]) });
        if (m[5] !== m[4]) out.push(' ', { t: 'span', a: { class: 'md-url' }, c: [`(${m[5]})`] });
      } else if (m[6] !== undefined) out.push({ t: 'strong', c: inline(m[6]) });
      else if (m[7] !== undefined) out.push({ t: 'del', c: inline(m[7]) });
      else out.push({ t: 'em', c: inline(m[8]) });
      last = re.lastIndex;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = null; // the paragraph or quote the next line continues
  let lists = []; // the open lists, outermost first: { indent, node }
  let blank = false; // the line before was blank
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = /^\s*(`{3,}|~{3,})/.exec(line))) {
      const body = [];
      while (++i < lines.length && !lines[i].trim().startsWith(m[1])) body.push(lines[i]);
      out.push({ t: 'pre', c: [{ t: 'code', c: [body.join('\n')] }] });
      para = null; lists = []; blank = false;
      continue;
    }
    if (!line.trim()) { para = null; blank = true; continue; }
    const afterBlank = blank;
    blank = false;
    if ((m = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line))) {
      out.push({ t: m[1].length <= 2 ? 'h4' : 'h5', c: inline(m[2]) });
      para = null; lists = [];
      continue;
    }
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push({ t: 'hr', c: [] });
      para = null; lists = [];
      continue;
    }
    if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1] || '')) {
      const head = { t: 'tr', c: cells(line).map((x) => ({ t: 'th', c: inline(x) })) };
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push({ t: 'tr', c: cells(lines[i]).map((x) => ({ t: 'td', c: inline(x) })) });
      i--;
      out.push({ t: 'table', c: [{ t: 'thead', c: [head] }, { t: 'tbody', c: rows }] });
      para = null; lists = [];
      continue;
    }
    if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      if (para && para.t === 'blockquote') para.c.push({ t: 'br', c: [] }, ...inline(m[1]));
      else { para = { t: 'blockquote', c: inline(m[1]) }; out.push(para); }
      lists = [];
      continue;
    }
    if ((m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line))) {
      const indent = m[1].replace(/\t/g, '    ').length;
      const tag = /\d/.test(m[2]) ? 'ol' : 'ul';
      while (lists.length && indent < lists[lists.length - 1].indent) lists.pop();
      let top = lists[lists.length - 1];
      if (!top || indent > top.indent || top.node.t !== tag) {
        if (top && indent <= top.indent) lists.pop(); // a list of the other kind at the same depth
        const parent = lists[lists.length - 1];
        const start = tag === 'ol' ? parseInt(m[2], 10) : 1;
        const node = { t: tag, a: start !== 1 ? { start: String(start) } : {}, c: [] };
        if (parent) parent.node.c[parent.node.c.length - 1].c.push(node);
        else out.push(node);
        lists.push((top = { indent, node }));
      }
      top.node.c.push({ t: 'li', c: inline(m[3]) });
      para = null;
      continue;
    }
    const deepest = lists[lists.length - 1];
    if (deepest && (!afterBlank || /^\s{2,}/.test(line))) {
      deepest.node.c[deepest.node.c.length - 1].c.push({ t: 'br', c: [] }, ...inline(line.trim()));
      continue;
    }
    lists = [];
    if (para && para.t === 'p') para.c.push({ t: 'br', c: [] }, ...inline(line.trim()));
    else { para = { t: 'p', c: inline(line.trim()) }; out.push(para); }
  }
  return out;
}

module.exports = { mdTree };
