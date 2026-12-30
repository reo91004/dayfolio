// The worker that reads Hangul documents for app/web/documents.js. It gets the bytes of a file and answers with
// the sizes of its pages, and then with each page it is asked for: a picture, and the text that lies on it.
import init, { HwpDocument } from '@rhwp/core';

let doc;
onmessage = async ({ data }) => {
  try {
    if (data.file) {
      await init({ module_or_path: 'hwp.wasm' });
      doc = new HwpDocument(data.file);
      const sizes = Array.from({ length: doc.pageCount() }, (_, i) => {
        const { width, height } = JSON.parse(doc.getPageInfo(i));
        return [width, height];
      });
      return postMessage({ sizes });
    }
    let last;
    const runs = [];
    for (const r of JSON.parse(doc.getPageTextLayout(data.page)).runs) {
      if (!r.text) continue;
      // Lines of one paragraph belong together, however the page breaks them.
      const paragraph = [r.secIdx, r.paraIdx, r.parentParaIdx, r.controlIdx, r.cellIdx, r.cellParaIdx].join();
      runs.push({ text: r.text, x: r.x, y: r.y, w: r.w, h: r.h, size: r.fontSize, apart: last !== undefined && last !== paragraph });
      last = paragraph;
    }
    const svg = doc.renderPageSvg(data.page);
    if (svg.length > 30e6) throw Error('too large a picture for the page');
    postMessage({ page: data.page, svg, runs });
  } catch (e) {
    postMessage({ page: data.page, error: String(e) });
  }
};
