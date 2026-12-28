const fs = require('fs');

function isBinaryStl(file, size) {
  if (size < 84) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(4);
    fs.readSync(fd, header, 0, 4, 80);
    return 84 + header.readUInt32LE(0) * 50 === size;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { isBinaryStl };
