const zlib = require('zlib');

/**
 * Safely extracts an AdmZip entry buffer, falling back to raw zlib inflate + central directory
 * CRC32 check when streaming ZIP64 data descriptors cause ADM-ZIP DESCRIPTOR_FAULTY (#77).
 */
function getZipEntryBuffer(entry) {
  try {
    return entry.getData();
  } catch (err) {
    const compressed = entry.getCompressedData();
    const method = entry.header ? entry.header.method : 8;
    let out;
    if (method === 0) {
      out = Buffer.from(compressed);
    } else if (method === 8) {
      out = zlib.inflateRawSync(compressed);
    } else {
      throw err;
    }
    if (entry.header && entry.header.crc && typeof zlib.crc32 === 'function') {
      const actualCrc = zlib.crc32(out) >>> 0;
      const expectedCrc = entry.header.crc >>> 0;
      if (actualCrc !== expectedCrc) {
        throw new Error('ZIP entry CRC32 mismatch');
      }
    }
    return out;
  }
}

module.exports = { getZipEntryBuffer };
