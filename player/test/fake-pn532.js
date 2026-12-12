// A pretend PN532 that speaks the UART protocol, with a tag you can put down and lift.
'use strict';
const { EventEmitter } = require('events');
const { takeFrame } = require('../lib/pn532');

class FakePN532 extends EventEmitter {
  constructor() {
    super();
    this.uid = null; // hex of the tag on the reader
    this.fieldOn = false;
    this.rx = Buffer.alloc(0);
    this.log = [];
  }
  reply(cmd, data) {
    const body = [0xd5, cmd + 1, ...data];
    const dcs = (0x100 - (body.reduce((a, b) => a + b, 0) & 0xff)) & 0xff;
    const f = Buffer.from([0x00, 0x00, 0xff, body.length, (0x100 - body.length) & 0xff, ...body, dcs, 0x00]);
    setTimeout(() => {
      this.emit('data', Buffer.from([0x00, 0x00, 0xff, 0x00, 0xff, 0x00]));
      // send the answer in two pieces, like a real serial line might
      setTimeout(() => {
        this.emit('data', f.subarray(0, 4));
        this.emit('data', f.subarray(4));
      }, 2);
    }, 1);
  }
  async write(buf) {
    // asleep after a reset: only a wake-up preamble gets its attention
    if (this.asleep) {
      if (buf[0] !== 0x55) return;
      this.asleep = false;
    }
    // drop the wake-up preamble
    let b = Buffer.concat([this.rx, buf]);
    while (b.length && b[0] === 0x55) b = b.subarray(1);
    const f = takeFrame(b);
    if (!f) {
      this.rx = b;
      return;
    }
    this.rx = Buffer.from(f.rest);
    // takeFrame expects D5 frames; read the host frame by hand
    const i = b.indexOf(Buffer.from([0x00, 0x00, 0xff]));
    const len = b[i + 3];
    const body = b.subarray(i + 5, i + 5 + len);
    const cmd = body[1];
    const data = [...body.subarray(2)];
    this.log.push(cmd);
    switch (cmd) {
      case 0x02: return this.reply(cmd, [0x32, 0x01, 0x06, 0x07]);
      case 0x14: return this.reply(cmd, []);
      case 0x32:
        if (data[0] === 0x01) this.fieldOn = data[1] === 0x01;
        return this.reply(cmd, []);
      case 0x4a: {
        if (!this.uid || !this.fieldOn) return this.reply(cmd, [0x00]);
        const id = [...Buffer.from(this.uid, 'hex')];
        return this.reply(cmd, [0x01, 0x01, 0x00, 0x44, 0x00, id.length, ...id]);
      }
      default: return this.reply(cmd, []);
    }
  }
}
module.exports = { FakePN532 };
