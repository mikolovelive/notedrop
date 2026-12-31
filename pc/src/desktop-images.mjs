// Verify PNG chunk checksums before accepting desktop uploads (Android rejects corrupt IDAT chunks).
const CRC_TABLE = Array.from({length:256}, (_, n) => {
  for(let i=0;i<8;i++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : (n >>> 1);
  return n >>> 0;
});
function validatePng(data) {
  let offset=8, header=false, pixels=false;
  while(offset+12 <= data.length) {
    const length=data.readUInt32BE(offset), end=offset+12+length;
    if(end>data.length) throw new Error('PNG 图片不完整，请重新导出');
    const type=data.toString('ascii',offset+4,offset+8);
    let crc=0xffffffff;
    for(let i=offset+4;i<end-4;i++) crc=CRC_TABLE[(crc ^ data[i]) & 255] ^ (crc >>> 8);
    if(((crc ^ 0xffffffff) >>> 0)!==data.readUInt32BE(end-4)) throw new Error('PNG 图片校验失败，手机无法显示，请重新导出');
    if(!header) {
      if(type!=='IHDR' || length!==13 || !data.readUInt32BE(offset+8) || !data.readUInt32BE(offset+12)) throw new Error('PNG 图片尺寸无效');
      header=true;
    }
    if(type==='IDAT') pixels=true;
    if(type==='IEND' && length===0 && pixels) return;
    offset=end;
  }
  throw new Error('PNG 图片不完整，请重新导出');
}
// Local desktop compose payload; never accept arbitrary file paths from HTTP.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export function decodeDesktopImages(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8) throw new Error('最多发送 8 张图片');
  let total = 0;
  return value.map(image => {
    const encoded = image?.base64;
    if (typeof encoded !== 'string' || !encoded.length || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
        encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded))
      throw new Error('图片编码无效或单张超过 10 MB');
    const data = Buffer.from(encoded, 'base64');
    if (data.toString('base64') !== encoded) throw new Error('图片编码无效');
    total += data.length;
    if (data.length > MAX_IMAGE_BYTES || total > MAX_TOTAL_BYTES) throw new Error('图片总大小不能超过 20 MB');
    let extension;
    if (data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) { validatePng(data); extension='png'; }
    else if (data[0]===255 && data[1]===216 && data[2]===255) extension='jpg';
    else if (['GIF87a','GIF89a'].includes(data.subarray(0,6).toString('ascii'))) extension='gif';
    else if (data.subarray(0,4).toString('ascii')==='RIFF' && data.subarray(8,12).toString('ascii')==='WEBP') extension='webp';
    else if (data[0]===66 && data[1]===77) extension='bmp';
    else throw new Error('支持 PNG、JPEG、WebP、GIF 和 BMP 图片');
    return {data,extension};
  });
}
