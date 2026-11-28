// Joins a video-only MP4 and an audio-only MP4 into one MP4 with both tracks,
// without re-encoding: the boxes are copied and the few numbers that point
// into them (track ids, sample offsets) are rewritten.
//
// Handles fragmented MP4 (what DASH serves, e.g. Reddit's DASH_720.mp4 and
// DASH_AUDIO_128.mp4) and plain MP4 with one mdat. Returns an array of parts
// to put in a Blob, so large files are not copied once more.
const GBMux = (() => {
  // ------------------------------------------------------------- reading

  function view(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function ascii(bytes, at, length) {
    return String.fromCharCode(...bytes.subarray(at, at + length));
  }

  function readBoxes(bytes, start, end) {
    const dv = view(bytes);
    const list = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = dv.getUint32(pos);
      const type = ascii(bytes, pos + 4, 4);
      let header = 8;
      if (size === 1) {
        size = Number(dv.getBigUint64(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < header || pos + size > end) throw new Error(`Broken MP4 (box ${type})`);
      list.push({ type, start: pos, end: pos + size, header });
      pos += size;
    }
    return list;
  }

  function children(bytes, box, skip = 0) {
    return readBoxes(bytes, box.start + box.header + skip, box.end);
  }

  function find(list, type) {
    return list.find((box) => box.type === type) ?? null;
  }

  function path(bytes, box, ...types) {
    let current = box;
    for (const type of types) {
      current = current && find(children(bytes, current), type);
    }
    return current;
  }

  function copy(bytes, box) {
    return bytes.slice(box.start, box.end);
  }

  function makeBox(type, parts) {
    const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    view(out).setUint32(0, size);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let at = 8;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  function makeFtyp() {
    const brands = ['isom', 'iso6', 'iso2', 'mp41'];
    const body = new Uint8Array(8 + brands.length * 4);
    const put = (at, text) => {
      for (let i = 0; i < 4; i++) body[at + i] = text.charCodeAt(i);
    };
    put(0, 'isom');
    view(body).setUint32(4, 0x200);
    brands.forEach((brand, i) => put(8 + i * 4, brand));
    return makeBox('ftyp', [body]);
  }

  // ------------------------------------------------- full boxes, by field

  function version(bytes, box) {
    return bytes[box.start + box.header];
  }

  function flags(bytes, box) {
    const at = box.start + box.header;
    return (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3];
  }

  // Unsigned number of 4 or 8 bytes.
  function getNumber(bytes, at, wide) {
    const dv = view(bytes);
    return wide ? Number(dv.getBigUint64(at)) : dv.getUint32(at);
  }

  function setNumber(bytes, at, wide, value) {
    const dv = view(bytes);
    if (wide) dv.setBigUint64(at, BigInt(Math.round(value)));
    else dv.setUint32(at, Math.min(Math.round(value), 0xffffffff));
  }

  const mvhdFields = (v) => ({ timescale: v ? 20 : 12, duration: v ? 24 : 16, nextTrack: v ? 108 : 96 });
  const tkhdFields = (v) => ({ id: v ? 20 : 12, duration: v ? 28 : 20 });

  // --------------------------------------------------------- one input

  function parse(bytes) {
    const top = readBoxes(bytes, 0, bytes.length);
    const moov = find(top, 'moov');
    if (!moov) throw new Error('Not an MP4 file');
    const moovKids = children(bytes, moov);
    const traks = moovKids.filter((box) => box.type === 'trak');
    if (traks.length !== 1) throw new Error(`Expected one track, found ${traks.length}`);
    const trak = traks[0];
    const mvhd = find(moovKids, 'mvhd');
    const mdhd = path(bytes, trak, 'mdia', 'mdhd');
    const hdlr = path(bytes, trak, 'mdia', 'hdlr');
    if (!mvhd || !mdhd || !hdlr) throw new Error('Incomplete MP4 file');
    const mvex = find(moovKids, 'mvex');
    return {
      bytes,
      top,
      moovKids,
      trak,
      mvhd,
      mvex,
      handler: ascii(bytes, hdlr.start + hdlr.header + 8, 4),
      trackScale: getNumber(bytes, mdhd.start + mdhd.header + (version(bytes, mdhd) ? 20 : 12), false),
      movieScale: getNumber(bytes, mvhd.start + mvhd.header + mvhdFields(version(bytes, mvhd)).timescale, false),
      movieDuration: getNumber(
        bytes,
        mvhd.start + mvhd.header + mvhdFields(version(bytes, mvhd)).duration,
        version(bytes, mvhd) === 1,
      ),
      fragmented: Boolean(mvex) || top.some((box) => box.type === 'moof'),
    };
  }

  // A copy of the input's trak with a new track id. Times counted in the
  // movie's timescale (track duration, edit list) are converted to `toScale`.
  function trakCopy(file, id, toScale) {
    const out = copy(file.bytes, file.trak);
    const root = readBoxes(out, 0, out.length)[0];
    const tkhd = path(out, root, 'tkhd');
    const v = version(out, tkhd);
    setNumber(out, tkhd.start + tkhd.header + tkhdFields(v).id, false, id);
    if (toScale && toScale !== file.movieScale) {
      const ratio = toScale / file.movieScale;
      const at = tkhd.start + tkhd.header + tkhdFields(v).duration;
      setNumber(out, at, v === 1, getNumber(out, at, v === 1) * ratio);
      const elst = path(out, root, 'edts', 'elst');
      if (elst) {
        const ev = version(out, elst);
        const count = getNumber(out, elst.start + elst.header + 4, false);
        const entry = ev ? 20 : 12;
        for (let i = 0; i < count; i++) {
          const at2 = elst.start + elst.header + 8 + i * entry;
          setNumber(out, at2, ev === 1, getNumber(out, at2, ev === 1) * ratio);
        }
      }
    }
    return out;
  }

  function mvhdCopy(file, nextTrack, duration) {
    const out = copy(file.bytes, file.mvhd);
    const box = readBoxes(out, 0, out.length)[0];
    const v = version(out, box);
    const fields = mvhdFields(v);
    setNumber(out, box.start + box.header + fields.nextTrack, false, nextTrack);
    if (duration != null) setNumber(out, box.start + box.header + fields.duration, v === 1, duration);
    return out;
  }

  // ------------------------------------------------------- fragmented MP4

  function trexCopy(file, id) {
    const trex = file.mvex && find(children(file.bytes, file.mvex), 'trex');
    if (!trex) throw new Error('Fragmented MP4 without trex');
    const out = copy(file.bytes, trex);
    setNumber(out, 12, false, id);
    return out;
  }

  // Each moof with the mdat after it, copied as one byte range so the sample
  // offsets inside (counted from the moof) stay right.
  function fragments(file, id) {
    const list = [];
    const { top, bytes } = file;
    for (let i = 0; i < top.length; i++) {
      if (top[i].type !== 'moof') continue;
      const moof = top[i];
      let j = i + 1;
      while (j < top.length && top[j].type !== 'mdat' && top[j].type !== 'moof') j++;
      const end = j < top.length && top[j].type === 'mdat' ? top[j].end : moof.end;
      const tfdt = path(bytes, moof, 'traf', 'tfdt');
      const time = tfdt
        ? getNumber(bytes, tfdt.start + tfdt.header + 4, version(bytes, tfdt) === 1) / file.trackScale
        : list.length;
      list.push({ file, id, moof, end, time, order: list.length });
    }
    return list;
  }

  function writeFragment(fragment, sequence, newStart) {
    const { file, moof, end, id } = fragment;
    const head = copy(file.bytes, moof);
    const root = readBoxes(head, 0, head.length)[0];
    for (const box of children(head, root)) {
      if (box.type === 'mfhd') setNumber(head, box.start + box.header + 4, false, sequence);
      if (box.type !== 'traf') continue;
      const tfhd = find(children(head, box), 'tfhd');
      if (!tfhd) continue;
      setNumber(head, tfhd.start + tfhd.header + 4, false, id);
      // An absolute base offset has to move with the fragment.
      if (flags(head, tfhd) & 0x1) {
        const at = tfhd.start + tfhd.header + 8;
        setNumber(head, at, true, getNumber(head, at, true) - moof.start + newStart);
      }
    }
    return [head, file.bytes.subarray(moof.end, end)];
  }

  function mergeFragmented(video, audio) {
    const mvexKids = children(video.bytes, video.mvex);
    const mehd = find(mvexKids, 'mehd');
    const mvex = makeBox('mvex', [...(mehd ? [copy(video.bytes, mehd)] : []), trexCopy(video, 1), trexCopy(audio, 2)]);
    const moov = makeBox('moov', [mvhdCopy(video, 3), trakCopy(video, 1), trakCopy(audio, 2, video.movieScale), mvex]);
    const ftyp = makeFtyp();

    const all = [...fragments(video, 1), ...fragments(audio, 2)];
    if (!all.length) throw new Error('No media fragments found');
    // Interleaved by time, so players can read both tracks as they go.
    all.sort((a, b) => a.time - b.time || a.id - b.id || a.order - b.order);

    const parts = [ftyp, moov];
    let offset = ftyp.length + moov.length;
    all.forEach((fragment, i) => {
      const written = writeFragment(fragment, i + 1, offset);
      parts.push(...written);
      offset += written[0].length + written[1].length;
    });
    return parts;
  }

  // ------------------------------------------------------------ plain MP4

  // Moves every chunk offset of a trak copy from its old file to the new one.
  function moveChunks(trak, ranges) {
    const root = readBoxes(trak, 0, trak.length)[0];
    const stbl = path(trak, root, 'mdia', 'minf', 'stbl');
    const table = stbl && (find(children(trak, stbl), 'stco') ?? find(children(trak, stbl), 'co64'));
    if (!table) throw new Error('MP4 without chunk offsets');
    const wide = table.type === 'co64';
    const count = getNumber(trak, table.start + table.header + 4, false);
    for (let i = 0; i < count; i++) {
      const at = table.start + table.header + 8 + i * (wide ? 8 : 4);
      const old = getNumber(trak, at, wide);
      const range = ranges.find((r) => old >= r.from && old < r.to);
      if (!range) throw new Error('Chunk outside the media data');
      const moved = range.at + (old - range.from);
      if (!wide && moved > 0xffffffff) throw new Error('File too large to join');
      setNumber(trak, at, wide, moved);
    }
  }

  function mergePlain(video, audio) {
    const audioDuration = (audio.movieDuration * video.movieScale) / audio.movieScale;
    const mvhd = mvhdCopy(video, 3, Math.max(video.movieDuration, audioDuration));
    const vTrak = trakCopy(video, 1);
    const aTrak = trakCopy(audio, 2, video.movieScale);
    const ftyp = makeFtyp();
    const moovSize = 8 + mvhd.length + vTrak.length + aTrak.length;

    const mdats = (file) => file.top.filter((box) => box.type === 'mdat');
    const payload = [...mdats(video), ...mdats(audio)].reduce((sum, box) => sum + box.end - box.start - box.header, 0);
    const large = payload + 8 > 0xffffffff;
    const mdatHeader = new Uint8Array(large ? 16 : 8);
    if (large) {
      view(mdatHeader).setUint32(0, 1);
      view(mdatHeader).setBigUint64(8, BigInt(payload + 16));
    } else {
      view(mdatHeader).setUint32(0, payload + 8);
    }
    mdatHeader.set([0x6d, 0x64, 0x61, 0x74], 4); // 'mdat'

    let cursor = ftyp.length + moovSize + mdatHeader.length;
    const data = [];
    const place = (file) =>
      mdats(file).map((box) => {
        const from = box.start + box.header;
        const range = { from, to: box.end, at: cursor };
        data.push(file.bytes.subarray(from, box.end));
        cursor += box.end - from;
        return range;
      });
    moveChunks(vTrak, place(video));
    moveChunks(aTrak, place(audio));

    const moov = makeBox('moov', [mvhd, vTrak, aTrak]);
    return [ftyp, moov, mdatHeader, ...data];
  }

  // ---------------------------------------------------------------- entry

  function merge(videoBytes, audioBytes) {
    let video = parse(videoBytes);
    let audio = parse(audioBytes);
    if (video.handler === 'soun' && audio.handler === 'vide') [video, audio] = [audio, video];
    if (video.handler !== 'vide' || audio.handler !== 'soun') throw new Error('Expected one video and one audio file');
    if (video.fragmented && audio.fragmented) return mergeFragmented(video, audio);
    if (!video.fragmented && !audio.fragmented) return mergePlain(video, audio);
    throw new Error('Mixed MP4 layouts');
  }

  return { merge, readBoxes };
})();

if (typeof module !== 'undefined') module.exports = GBMux;
