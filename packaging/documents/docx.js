// What app/web/documents.js uses for Word files.
import JSZip from 'jszip';
export { parseAsync, renderDocument } from 'docx-preview';

// Whether a file unpacks to more than the page can take. The sizes a ZIP tells of itself may be wrong, so the
// parts are unpacked and counted. JSZip does it in small steps, and the window goes on meanwhile.
export async function tooLarge(data, most) {
  const zip = await JSZip.loadAsync(data);
  let all = 0,
    xml = 0,
    tags = 0;
  for (const part of Object.values(zip.files)) {
    const large = await new Promise((done, fail) => {
      const stream = part.internalStream('uint8array');
      stream
        .on('data', (bytes) => {
          all += bytes.length;
          if (/\.(xml|rels)$/i.test(part.name)) {
            xml += bytes.length;
            for (const b of bytes) if (b === 60) tags++; // <
          }
          if (all > most.all || xml > most.xml || tags > most.tags) stream.pause(), done(true);
        })
        .on('error', fail)
        .on('end', () => done(false))
        .resume();
    });
    if (large) return true;
  }
  return false;
}
