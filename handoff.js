// Sends a prompt from the glasses to the owner's computer, and hears back when it lands.
// Messages go through public MQTT brokers that welcome browser connections. Each message is
// AES-GCM encrypted with a key derived from the library key, on a channel name derived from it too,
// so the brokers only ever carry unreadable data. Two brokers are used at once in case one is down.
(() => {
  // shiftr.io runs on the standard web port (443), which phone networks that block the other two still allow.
  // It carries messages up to about 64 KB and keeps none, so it complements the other two rather than replacing them.
  const BROKERS = [{ url: "wss://broker.emqx.io:8084/mqtt" }, { url: "wss://broker.hivemq.com:8884/mqtt" },
    { url: "wss://public.cloud.shiftr.io", user: "public", pass: "public" }];
  const enc = new TextEncoder(), dec = new TextDecoder();
  const bytes = b => Uint8Array.from(atob(b.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  const b64 = u => { let s = ""; for (const x of new Uint8Array(u)) s += String.fromCharCode(x); return btoa(s); };
  const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  const len = n => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; o.push(d); } while (n); return o; };
  const packet = (head, body) => { const h = [head, ...len(body.length)], out = new Uint8Array(h.length + body.length); out.set(h); out.set(body, h.length); return out; };

  // A minimal MQTT 3.1.1 client: connect, subscribe, publish at most once, keep alive, reconnect.
  function broker({ url, user, pass }, topics, onPayload, onState) {
    let ws, ready = false, wait = [], timer, ping, buf = new Uint8Array(0), delay = 1000;
    const id = "ast" + crypto.getRandomValues(new Uint32Array(2)).join("");
    const connect = () => {
      clearTimeout(timer); ready = false;
      try { ws = new WebSocket(url, ["mqtt"]); } catch { return later(); }
      ws.binaryType = "arraybuffer";
      ws.onopen = () => ws.send(packet(0x10, user ? [...str("MQTT"), 4, 0xC2, 0, 60, ...str(id), ...str(user), ...str(pass)]
        : [...str("MQTT"), 4, 2, 0, 60, ...str(id)]));
      ws.onmessage = e => {
        const add = new Uint8Array(e.data), all = new Uint8Array(buf.length + add.length); all.set(buf); all.set(add); buf = all;
        for (;;) {
          let i = 1, n = 0, m = 1, d;
          do { if (i >= buf.length) return; d = buf[i++]; n += (d & 127) * m; m *= 128; } while (d & 128);
          if (buf.length < i + n) return;
          const type = buf[0] & 0xf0, qos = (buf[0] >> 1) & 3, body = buf.subarray(i, i + n); buf = buf.slice(i + n);
          if (type === 0x20) { if (body[1] === 0) ws.send(packet(0x82, [0, 1, ...topics.flatMap(t => [...str(t), 0])])); else ws.close(); }
          else if (type === 0x90) {
            ready = true; delay = 1000; onState(true);
            wait.splice(0).forEach(f => f(true));
            clearInterval(ping); ping = setInterval(() => ws.readyState === 1 && ws.send(new Uint8Array([0xc0, 0])), 30000);
          } else if (type === 0x30) {
            const tl = (body[0] << 8) | body[1], start = 2 + tl + (qos ? 2 : 0);
            onPayload(dec.decode(body.subarray(start)));
          }
        }
      };
      ws.onclose = () => { ready = false; clearInterval(ping); buf = new Uint8Array(0); onState(false); wait.splice(0).forEach(f => f(false)); later(); };
      ws.onerror = () => {};
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(connect, delay); delay = Math.min(delay * 2, 30000); };
    connect();
    return {
      ready: ms => ready ? Promise.resolve(true) : new Promise(f => { wait.push(f); setTimeout(() => f(false), ms); }),
      publish: (text, to, keep) => { if (!ready) return false; ws.send(packet(keep ? 0x31 : 0x30, [...str(to), ...enc.encode(text)])); return true; },
      up: () => ready,
    };
  }

  async function open(keyText, { tray = false, docs = false } = {}) {
    const raw = bytes(keyText);
    const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("aiskillteam-handoff-v1") },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array([...enc.encode("aiskillteam-handoff-topic-v1:"), ...raw]));
    const topic = "aiskillteam/h1/" + [...new Uint8Array(digest)].slice(0, 20).map(x => x.toString(16).padStart(2, "0")).join("");
    const seal = async msg => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return b64(iv) + "." + b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(msg))));
    };
    const unseal = async text => {
      const [iv, box] = String(text).split(".");
      return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(iv) }, key, bytes(box))));
    };
    const listeners = new Set(), states = new Set(), seen = new Map();
    const onPayload = async text => {
      let m; try { m = await unseal(text); } catch { return; }            // not ours, or tampered with
      const tag = m.n + ":" + m.type;                                       // the same message arrives once per broker
      if (seen.has(tag)) return; seen.set(tag, Date.now());
      for (const [k, t] of seen) if (Date.now() - t > 10 * 60e3) seen.delete(k);
      listeners.forEach(f => f(m));
    };
    // The newest prompt is also kept, encrypted, on a second channel, so a phone that opens the tray
    // a little later still finds it. The computer helper doesn't read that one, so nothing is placed twice.
    const last = topic + "/last";
    // The owner's documents list is kept the same way on its own channel, so the glasses get it as soon as they connect.
    const list = topic + "/docs";
    const conns = BROKERS.map(u => broker(u, [topic, ...(tray ? [last] : []), ...(docs ? [list] : [])], onPayload, () => { const up = conns?.some(c => c.up()); states.forEach(f => f(up)); }));
    async function send(msg, { keep = false, docsList = false } = {}) {
      if (!conns.some(c => c.up())) await Promise.race(conns.map(c => c.ready(5000).then(ok => ok || new Promise(() => {})))
        .concat(new Promise(f => setTimeout(f, 5000))));
      const text = await seal(msg);
      if (docsList) {                                 // kept by the broker for glasses that connect later
        const now = conns.map(c => c.publish(text, list, true)).some(Boolean);
        conns.forEach(c => c.ready(10000).then(up => up && c.publish(text, list, true)));
        if (!now) throw new Error("offline");
        return;
      }
      const sent = conns.map(c => c.publish(text, topic)).some(Boolean);
      if (keep) conns.forEach(c => c.ready(10000).then(up => up && c.publish(text, last, true)));   // each broker as it connects
      if (!sent) throw new Error("offline");
    }
    function listen(onMessage, onState = () => {}) {
      listeners.add(onMessage); states.add(onState); onState(conns.some(c => c.up()));
      return () => { listeners.delete(onMessage); states.delete(onState); };
    }
    return { topic, send, listen };
  }
  (typeof window !== "undefined" ? window : self).Handoff = { open };
})();
