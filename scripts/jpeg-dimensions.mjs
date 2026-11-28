import assert from 'node:assert/strict';

export function jpegDimensions(data){
  assert.equal(data.readUInt16BE(0),0xffd8,'JPEG signature');
  for(let offset=2;offset<data.length;){
    assert.equal(data[offset++],0xff,'JPEG marker');
    while(data[offset]===0xff)offset++;
    const marker=data[offset++];
    if(marker===0xd9||marker===0xda)break;
    const length=data.readUInt16BE(offset);
    if([0xc0,0xc1,0xc2].includes(marker))return [data.readUInt16BE(offset+5),data.readUInt16BE(offset+3)];
    assert.ok(length>=2);offset+=length;
  }
  throw Error('JPEG dimensions missing');
}
