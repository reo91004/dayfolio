// What app/web/pdf.js uses of Mozilla pdf.js: the legacy build, for older WebKit.
// The viewer reads the library from a global that the library sets, so the order of these imports matters.
export { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
export { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
