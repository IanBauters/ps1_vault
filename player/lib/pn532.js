// PN532 NFC reader, over UART (the module's default "HSU" mode) or I2C.
// Only what the console needs: find one tag, report its ID, notice when it's gone.
'use strict';
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { EventEmitter } = require('events');

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CMD = { GetFirmwareVersion: 0x02, SAMConfiguration: 0x14, RFConfiguration: 0x32, InListPassiveTarget: 0x4a };
const ACK = Buffer.from([0x00, 0x00, 0xff, 0x00, 0xff, 0x00]);

function frame(cmd, data = []) {
  const body = [0xd4, cmd, ...data];
  const len = body.length;
  const dcs = (0x100 - (body.reduce((a, b) => a + b, 0) & 0xff)) & 0xff;
  return Buffer.from([0x00, 0x00, 0xff, len, (0x100 - len) & 0xff, ...body, dcs, 0x00]);
}

/**
 * Take the first complete frame out of a byte buffer.
 * Returns { type: 'ack' | 'nack' | 'data' | 'error', payload, rest } or null when more bytes are needed.
 */
function takeFrame(buf) {
  let i = 0;
  for (; i + 2 < buf.length; i++) if (buf[i] === 0x00 && buf[i + 1] === 0x00 && buf[i + 2] === 0xff) break;
  if (i + 2 >= buf.length) return null;
  const s = i + 3;
  if (buf.length < s + 2) return null;
  const len = buf[s];
  const lcs = buf[s + 1];
  if (len === 0x00 && lcs === 0xff) return { type: 'ack', rest: buf.subarray(s + 3 > buf.length ? buf.length : s + 3) };
  if (len === 0xff && lcs === 0x00) return { type: 'nack', rest: buf.subarray(Math.min(buf.length, s + 3)) };
  if (((len + lcs) & 0xff) !== 0) return { type: 'error', rest: buf.subarray(s) };
  if (buf.length < s + 2 + len + 2) return null;
  const body = buf.subarray(s + 2, s + 2 + len);
  const dcs = buf[s + 2 + len];
  const sum = (body.reduce((a, b) => a + b, 0) + dcs) & 0xff;
  const rest = buf.subarray(s + 2 + len + 2);
  if (sum !== 0 || body[0] !== 0xd5) return { type: 'error', rest };
  return { type: 'data', cmd: body[1] - 1, payload: body.subarray(2), rest };
}

/** UART: anything with write(buf) and 'data' events (a serial port, or a fake in the tests). */
class UartTransport {
  constructor(port) {
    this.port = port;
    this.rx = Buffer.alloc(0);
    this.waiters = [];
    port.on('data', (b) => {
      this.rx = Buffer.concat([this.rx, b]);
      this.waiters.splice(0).forEach((w) => w());
    });
    this.awake = false;
  }
  async send(buf) {
    this.rx = Buffer.alloc(0);
    // the first command after power-up needs a long preamble to wake the chip
    const pre = this.awake ? Buffer.alloc(0) : Buffer.from([0x55, 0x55, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    this.awake = true;
    await this.port.write(Buffer.concat([pre, buf]));
  }
  async readFrame(timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const f = takeFrame(this.rx);
      if (f) {
        this.rx = Buffer.from(f.rest);
        return f;
      }
      const left = end - Date.now();
      if (left <= 0) throw new Error('No answer from the NFC reader');
      await new Promise((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiters.push(() => (clearTimeout(t), resolve()));
      });
    }
  }
}

/** The real serial port, opened without native modules: stty sets it up, fs reads and writes. */
async function openSerial(device, baud = 115200) {
  await run('stty', ['-F', device, String(baud), 'raw', '-echo', '-echoe', '-echok', '-ixon', '-ixoff', '-crtscts', 'clocal', 'cread', 'min', '0', 'time', '1']);
  const fd = fs.openSync(device, fs.constants.O_RDWR | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
  const em = new EventEmitter();
  let closed = false;
  const buf = Buffer.alloc(256);
  (async () => {
    while (!closed) {
      let n = 0;
      try {
        n = fs.readSync(fd, buf, 0, buf.length, null);
      } catch (e) {
        if (e.code !== 'EAGAIN') em.emit('error', e);
      }
      if (n > 0) em.emit('data', Buffer.from(buf.subarray(0, n)));
      else await sleep(5);
    }
  })();
  em.write = (b) => new Promise((resolve, reject) => fs.write(fd, b, (err) => (err ? reject(err) : resolve())));
  em.close = () => {
    closed = true;
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
  };
  return em;
}

/** I2C through i2c-tools (no native modules). The chip answers every read with a ready byte first. */
class I2cTransport {
  constructor(bus = 1, addr = 0x24, exec = run) {
    this.bus = String(bus);
    this.addr = `0x${addr.toString(16)}`;
    this.exec = exec;
    this.pending = null;
  }
  async send(buf) {
    await this.exec('i2ctransfer', ['-y', this.bus, `w${buf.length}@${this.addr}`, ...[...buf].map((b) => `0x${b.toString(16).padStart(2, '0')}`)]);
    this.pending = 'ack';
  }
  async read(n) {
    const { stdout } = await this.exec('i2ctransfer', ['-y', this.bus, `r${n}@${this.addr}`]);
    return Buffer.from(stdout.trim().split(/\s+/).map((x) => parseInt(x, 16)));
  }
  async readFrame(timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const r = await this.read(this.pending === 'ack' ? 7 : 64);
      if (r[0] & 0x01) {
        const f = takeFrame(r.subarray(1));
        if (f) {
          this.pending = f.type === 'ack' ? 'data' : null;
          return f;
        }
      }
      if (Date.now() > end) throw new Error('No answer from the NFC reader');
      await sleep(10);
    }
  }
}

class PN532 {
  constructor(transport) {
    this.t = transport;
    this.lock = Promise.resolve();
  }
  command(cmd, data = [], timeout = 1000) {
    const job = this.lock.then(async () => {
      await this.t.send(frame(cmd, data));
      const ack = await this.t.readFrame(Math.min(timeout, 500));
      if (ack.type !== 'ack') throw new Error('The NFC reader did not acknowledge');
      const res = await this.t.readFrame(timeout);
      if (res.type !== 'data' || res.cmd !== cmd) throw new Error('Unexpected answer from the NFC reader');
      return res.payload;
    });
    this.lock = job.catch(() => {});
    return job;
  }
  async begin() {
    const fw = await this.command(CMD.GetFirmwareVersion);
    await this.command(CMD.SAMConfiguration, [0x01, 0x14, 0x01]);
    // give up quickly when there's no tag, so polling stays snappy
    await this.command(CMD.RFConfiguration, [0x05, 0xff, 0x01, 0x02]);
    return { ic: fw[0], version: `${fw[1]}.${fw[2]}` };
  }
  async field(on) {
    await this.command(CMD.RFConfiguration, [0x01, on ? 0x01 : 0x00]);
  }
  /** The ID of the tag on the reader, as hex, or null. */
  async readUid() {
    const r = await this.command(CMD.InListPassiveTarget, [0x01, 0x00], 1000);
    if (!r.length || r[0] === 0) return null;
    const len = r[5];
    return Buffer.from(r.subarray(6, 6 + len)).toString('hex').toUpperCase();
  }
}

/**
 * Polls the reader and emits 'tag' (uid) when one is put down and 'removed' (uid) when it's lifted.
 * The field is switched off between reads, so a tag that stays put is found again every time.
 */
class TagWatcher extends EventEmitter {
  constructor(reader, { interval = 250, missesToRemove = 3 } = {}) {
    super();
    this.reader = reader;
    this.interval = interval;
    this.missesToRemove = missesToRemove;
    this.current = null;
    this.misses = 0;
    this.running = false;
  }
  async start() {
    this.running = true;
    while (this.running) {
      let uid = null;
      try {
        await this.reader.field(true);
        uid = await this.reader.readUid();
        await this.reader.field(false);
        this.failures = 0;
      } catch (e) {
        this.failures = (this.failures || 0) + 1;
        if (this.failures === 3) this.emit('error', e);
        // the reader may have reset (a power dip, a loose wire): wake it up and set it up again
        if (this.failures % 2 === 0) {
          try {
            if (this.reader.t) this.reader.t.awake = false;
            await this.reader.begin();
            this.emit('recovered');
            this.failures = 0;
          } catch {
            /* still gone: try again in a moment */
          }
        }
        await sleep(1000);
        continue;
      }
      if (uid) {
        this.misses = 0;
        if (uid !== this.current) {
          if (this.current) this.emit('removed', this.current);
          this.current = uid;
          this.emit('tag', uid);
        }
      } else if (this.current && ++this.misses >= this.missesToRemove) {
        const old = this.current;
        this.current = null;
        this.emit('removed', old);
      }
      await sleep(this.interval);
    }
  }
  stop() {
    this.running = false;
  }
}

async function openReader({ reader = 'uart', serial = '/dev/serial0', i2cBus = 1 } = {}) {
  const transport = reader === 'i2c' ? new I2cTransport(i2cBus) : new UartTransport(await openSerial(serial));
  const r = new PN532(transport);
  const fw = await r.begin();
  return { reader: r, fw, transport };
}

module.exports = { frame, takeFrame, UartTransport, I2cTransport, PN532, TagWatcher, openReader, CMD, ACK };
