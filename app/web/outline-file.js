'use strict';

// Counted body blocks keep ordinary Markdown readable without confusing its headings with outline levels.
function outlineFileText(text) {
  const lines = text.split('\n'), file = ['<!-- dayfolio:outline v1 -->'];
  for (let i = 0; i < lines.length;) {
    if (outlineParts(lines[i]).level === 4) {
      const body = [];
      while (i < lines.length && outlineParts(lines[i]).level === 4) body.push(lines[i++].slice(9));
      file.push(`<!-- dayfolio:body ${body.length} -->`);
      for (const line of body) file.push(line);
    } else {
      if (/^<!-- dayfolio:(?:body|literal) \d+ -->$/.test(lines[i])) file.push('<!-- dayfolio:literal 1 -->');
      file.push(lines[i++]);
    }
  }
  return file.join('\n');
}

function readOutlineFile(source) {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] === '<!-- dayfolio:outline v1 -->') {
    const text = [];
    for (let i = 1; i < lines.length;) {
      const block = /^<!-- dayfolio:(body|literal) (\d+) -->$/.exec(lines[i]);
      if (!block) {
        text.push(lines[i++]);
        continue;
      }
      const count = Number(block[2]);
      if (!Number.isSafeInteger(count) || count < 1 || count > lines.length - i - 1 || (block[1] === 'literal' && count !== 1))
        throw new Error('목차표 Markdown의 본문 줄 수가 맞지 않습니다.');
      for (let n = 0; n < count; n++) {
        const line = lines[++i];
        text.push(block[1] === 'body' ? outlineLine(4, line) : line);
      }
      i++;
    }
    return text.join('\n');
  }

  // Inside a fence, list marks and separators are code, including nested or longer fences.
  let fence = null;
  return lines.map((line) => {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return outlineLine(4, line);
    }
    if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      fence = marker[1];
      return outlineLine(4, line);
    }
    const parts = outlineParts(line);
    return parts.cut || (parts.level !== null && parts.level !== 4) ? line : outlineLine(4, line);
  }).join('\n');
}
