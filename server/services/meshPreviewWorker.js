const fs = require('fs');
const zlib = require('zlib');
const AdmZip = require('adm-zip');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { parentPort, workerData } = require('worker_threads');
const { isBinaryStl } = require('../utils/stlFormat');
const { gcodeToolpath } = require('../utils/gcodeToolpath');
const { getZipEntryBuffer } = require('../utils/zipEntry');

function readZipEntry(src) {
  const [zipPath, entryPath] = src.split('::');
  return getZipEntryBuffer(new AdmZip(zipPath).getEntry(entryPath));
}

function asciiToBinary(text) {
  let count = 0;
  for (let i = text.indexOf('endfacet'); i !== -1; i = text.indexOf('endfacet', i + 8)) count++;
  if (count === 0) throw new Error('no facets found');

  const out = Buffer.alloc(84 + count * 50);
  out.write('GyroidVault preview mesh', 0, 'latin1');
  const facet = /facet\s+normal\s+(\S+)\s+(\S+)\s+(\S+)\s+outer\s+loop\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  let n = 0;
  let m;
  while (n < count && (m = facet.exec(text))) {
    const off = 84 + n * 50;
    for (let k = 0; k < 12; k++) out.writeFloatLE(parseFloat(m[k + 1]) || 0, off + k * 4);
    n++;
  }
  if (n === 0) throw new Error('no facets parsed');
  out.writeUInt32LE(n, 80);
  return { data: out.subarray(0, 84 + n * 50), triangles: n };
}

async function run() {
  const { src, dest } = workerData;
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  const input = src.includes('::') ? readZipEntry(src) : null;
  const size = input ? input.length : fs.statSync(src).size;

  let source;
  let details;
  if (/\.gcode$/i.test(src)) {
    const { data, header } = gcodeToolpath(input || fs.readFileSync(src));
    source = Readable.from([data]);
    details = `${header.count} points, ${header.layers.length} layers`;
  } else if (isBinaryStl(src, size)) {
    source = fs.createReadStream(src);
    details = `${(size - 84) / 50} triangles, binary`;
  } else {
    const converted = asciiToBinary(fs.readFileSync(src, 'latin1'));
    source = Readable.from([converted.data]);
    details = `${converted.triangles} triangles, ascii`;
  }

  try {
    await pipeline(source, zlib.createGzip({ level: 6 }), fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  parentPort.postMessage({ details, inputBytes: size, outputBytes: fs.statSync(dest).size });
}

run().catch(err => { throw err; });
