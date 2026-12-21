(async () => {
  const { topics, apps, prompts } = window.LIBRARY;
  const app = document.getElementById("app"), say = document.getElementById("say");
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
  let favs = new Set(load("favs", [])), sort = load("sort", "free");
  // Prompts the wearer writes themselves. They're kept on these glasses and always sit in My prompts.
  const mine = load("mine", []);
  prompts.push(...mine);
  const keepMine = () => save("mine", mine.map(({ id, t, g, x, n, own }) => ({ id, t, g, x, n, own })));
  // Every prompt is open to all: the full collection is a large file, so it loads after the menu
  // shows, and a saved copy makes later launches instant (a fresh copy is fetched quietly for next time).
  // The owner's private link (#k= or ?k=) now only carries the key that lets these glasses send to their computer.
  let unlocked = false;
  // Plain JSON only (the server compresses it in transit): some devices can't unpack gzip themselves.
  // Saved copies are optional: a device whose storage is missing or slow just fetches.
  const quick = (p, ms = 1500) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
  const storage = () => quick(typeof caches !== "undefined" ? caches.open("vault") : null);
  async function collection() {
    const url = "library-open.json?v=1";
    const box = await storage();
    const saved = await quick(box?.match(url).then(r => r?.text()));
    const fresh = () => fetch(url, { cache: "no-cache" }).then(async r => {
      if (!r.ok) throw new Error("library " + r.status);
      const t = await r.text(); box?.put(url, new Response(t)).catch(() => {}); return t;
    });
    if (saved) {
      try { const v = JSON.parse(saved); setTimeout(() => fresh().catch(() => {}), 5000); return v; }
      catch { /* damaged copy: use a fresh one */ }
    }
    return JSON.parse(await fresh());
  }
  const diag = { lib: "waiting", bundle: "waiting" };   // shown on an empty Documents screen, for troubleshooting
  async function unlock() {
    try {
      const { texts, extra } = await collection();
      for (const p of prompts) p.x = texts[p.id] ?? p.x;
      prompts.push(...extra);
      topics.push(...[...new Set(extra.map(p => p.g))].filter(g => !topics.includes(g) && !apps.includes(g)).sort());
      diag.lib = "ok " + prompts.length;
      return true;
    } catch (e) { diag.lib = "error " + String(e?.message ?? e).slice(0, 80); return false; }
  }
  const query = new URLSearchParams(location.search);
  // The key may come as 64 lowercase hex characters, which survive installers that change letter case.
  const fromHex = h => /^[0-9a-f]{64}$/i.test(h ?? "") ? btoa(String.fromCharCode(...h.match(/../g).map(x => parseInt(x, 16))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : h;
  const linkKey = fromHex(new URLSearchParams(location.hash.slice(1)).get("k") ?? query.get("k"));
  if (linkKey) { query.delete("k"); history.replaceState(history.state, "", location.pathname + (query.size ? "?" + query : "")); save("key", linkKey); }
  const key = linkKey ?? load("key", null);
  const opening = (async () => (unlocked = await unlock()))();

  // Send to computer: the AI SKILL TEAM Handoff helper on the owner's computer places the prompt in an
  // open chat box. It never presses Send. Only devices holding the library key can send or read these.
  let handoff = null, waiting = new Map(), heard = new Map();
  let linking = null, linkUp = null, downTimer;
  const link = () => linking ??= (async () => {   // connects ahead of time, so a send goes out at once
    if (!key || !window.Handoff) throw new Error("no key");
    const h = await Handoff.open(key, { docs: true });
    h.listen(m => {
      if (m?.type === "done" || m?.type === "enhanced") waiting.get(m.n)?.(m);
      if (m?.type === "got") heard.get(m.n)?.();
      if (m?.type === "docs" && !(m.ts < docsTs)) gotDocs(m);
      if (m?.type === "preview") previews.get(m.id)?.resolve?.(m);
    }, up => {                                     // the menu says when the computer can't be reached
      const set = v => {
        if (v === linkUp) return; linkUp = v;
        if (v) h.send({ type: "hello", n: crypto.randomUUID(), ts: Date.now(), build: document.querySelector("meta[name=build]")?.content,
          docs: docs.length, favs: favs.size, prompts: prompts.length, ua: navigator.userAgent.slice(0, 160), caps: { gum: !!navigator.mediaDevices?.getUserMedia, sr: !!(self.SpeechRecognition || self.webkitSpeechRecognition), rec: typeof MediaRecorder !== "undefined" } }).catch(() => {});   // for troubleshooting
      };
      clearTimeout(downTimer);
      if (up) set(true); else downTimer = setTimeout(() => set(false), 8000);   // brief drops and startup don't count
    });
    return handoff = h;
  })().catch(e => { linking = null; throw e; });
  // Documents: the files in the AI SKILL TEAM Documents folder on the owner's computer. The list comes
  // from the helper there (never from this site) and is kept here so the menu shows it at once.
  const asDoc = d => ({ id: "doc:" + d.id, file: d.id, t: d.name, g: d.box === "images" ? "Images" : "Documents", doc: true,
    n: d.size < 1e6 ? Math.max(1, Math.round(d.size / 1e3)) + " KB" : (d.size / 1e6).toFixed(1) + " MB" });
  let docs = load("docs", []).map(asDoc), docsAsk = null, docsTs = 0, docsNote = null;
  function gotDocs(m) {
    docsAsk = null; if (m.ts) docsTs = m.ts;
    if (m.items) { docs = m.items.map(asDoc); save("docs", m.items); docsNote = null; }
    if ((cur?.s === "home" && !cur.q) || (cur?.s === "list" && (cur.k === "docs" || cur.k === "images"))) render(cur, document.activeElement?.id);
  }
  // A document's card shows its text, or the picture, fetched from the computer when the card opens.
  const previews = new Map();
  function preview(p) {
    let got = previews.get(p.file);
    if (got && got.at === p.n) return got.promise;
    let resolve; const promise = new Promise(r => { resolve = r; });
    previews.set(p.file, got = { at: p.n, promise, resolve });
    link().then(h => h.send({ type: "preview?", n: crypto.randomUUID(), id: p.file, ts: Date.now() })).catch(() => resolve({ kind: "error" }));
    setTimeout(() => resolve({ kind: "error" }), 15000);
    promise.then(m => { if (m.kind === "error") previews.delete(p.file); });
    return promise;
  }
  function showPreview(p, body) {
    body.replaceChildren(el("p", { className: "hint", textContent: "Loading a preview…" }));
    preview(p).then(m => {
      if (!body.isConnected) return;
      if (m.kind === "text" && m.text.trim()) body.replaceChildren(...m.text.split(/\n+/).map(t => el("p", { textContent: t })));
      else if (m.kind === "image") body.replaceChildren(el("img", { className: "doc-img", alt: p.t, src: `data:${m.mime};base64,${m.b64}` }));
      else body.replaceChildren(el("p", { className: "hint", textContent: m.kind === "error"
        ? "Couldn't load a preview. You can still double pinch to attach it." : "No preview for this kind of file. You can still double pinch to attach it." }));
    });
  }
  // The lists and previews also come from an encrypted copy on this site that the owner's computer keeps
  // up to date, so they show at once (from the saved copy) even before the computer answers.
  let bundleOpened = false, haveCopy = false;
  async function bundle() {
    if (!key) { diag.bundle = "no key"; return; }
    if (!diag.key) try {                          // a published fingerprint of the right key (it can't be turned back into the key)
      const raw = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const mine = [...new Uint8Array(await crypto.subtle.digest("SHA-256", raw))].map(b => b.toString(16).padStart(2, "0")).join("");
      const { sha256 } = await (await fetch("key-check.json?t=" + Date.now(), { cache: "no-store" })).json();
      diag.key = mine === sha256 ? "ok" : "wrong";
      if (diag.key === "wrong" && cur?.s === "list") render(cur, document.activeElement?.id);
    } catch { /* checked again next time */ }
    const url = "docs-bundle.json";
    const box = await storage();
    const open = async text => {
      const v = JSON.parse(text), b = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
      const raw = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
      const k = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode("aiskillteam-docs-bundle-v1") },
        base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b(v.iv) }, k, b(v.data));
      const { items, previews: pv, ts } = JSON.parse(new TextDecoder().decode(plain));
      for (const d of items) if (pv[d.id] && pv[d.id].kind !== "error") {
        const p = asDoc(d); previews.set(d.id, { at: p.n, promise: Promise.resolve(pv[d.id]) });
      }
      diag.bundle = "ok " + items.length;
      if (!(ts < docsTs)) gotDocs({ items, ts });
    };
    if (!bundleOpened) {                          // the saved copy, at once
      bundleOpened = true;
      const saved = await quick(box?.match(url).then(r => r?.text()));
      if (saved) haveCopy = await open(saved).then(() => true, e => { diag.bundle = "saved copy: " + String(e?.message ?? e).slice(0, 60); return false; });
    }
    try {                                         // a tiny stamp says whether there's a newer copy to fetch
      const { v } = await (await fetch("docs-version.json?t=" + Date.now(), { cache: "no-store" })).json();
      if (!v || (haveCopy && v === load("docsV", null))) return;   // already showing this copy
      const r = await fetch(url + "?v=" + v, { cache: "no-store" });
      if (!r.ok) { diag.bundle = "fetch " + r.status; return; }
      const text = await r.text();
      await open(text); haveCopy = true; box?.put(url, new Response(text)).catch(() => {}); save("docsV", v);
    } catch (e) { if (!haveCopy) diag.bundle = "error " + String(e?.name ?? "") + " " + String(e?.message ?? e).slice(0, 80); }
  }
  async function askDocs() {
    const h = await link().catch(() => null);
    if (!h) return;
    const n = docsAsk = crypto.randomUUID();
    h.send({ type: "docs?", n, ts: Date.now() }).catch(() => {});
    setTimeout(() => { if (docsAsk === n) gotDocs({ items: null }); }, 8000);
  }
  async function sendTo(p, to, button) {
    const show = t => { if (button.isConnected) button.textContent = t; say.textContent = t; };
    show("Sending to your computer…");
    try {
      const h = await link(), n = crypto.randomUUID();
      const msg = p.doc ? { type: "use", to, n, kind: "doc", id: p.file, title: p.t, ts: Date.now() }
        : { type: "use", to, n, id: p.id, app: p.g, title: p.t, ts: Date.now() };
      if (!p.doc && p.x.length < 20000) msg.x = p.x;   // the text travels with it, encrypted
      let got = false;
      const done = new Promise(ok => {
        waiting.set(n, ok);
        heard.set(n, () => { got = true; show(p.doc ? "Attaching it…" : "Placing it…"); setTimeout(() => ok(null), 25000); });   // a new chat tab can take a while
        setTimeout(() => { if (!got) ok(null); }, 6000);
      });
      await h.send(msg);
      const m = await done; waiting.delete(n); heard.delete(n);
      show(m?.ok ? `In ${m.where}. Press Enter on your computer.`
        : m?.why === "no-docs-service" || /^docs /.test(m?.why ?? "") ? "Your computer's Documents service isn't running."
        : m?.why === "not-found" && p.doc ? "That file is no longer in your Documents folder."
        : m?.why === "too-big" ? "That file is too big to attach (over 25 MB)."
        : m?.why === "needs-permission" ? "Your Mac needs to allow AI SKILL TEAM Paste. Check your Mac's screen."
        : m ? `Your computer couldn't place it${m.where ? " in " + m.where : ""}.`
        : got ? "Your computer has it. Check the chat window."
        : "No answer. Is your computer on, with the helper running?");
    } catch { show("Couldn't send. Check your connection."); }
    setTimeout(() => { if (button.isConnected) button.textContent = "Send to computer"; }, 6000);
  }



  const SORTS = { free: "Free first", az: "A to Z", za: "Z to A", group: "By topic or app" };
  const SEARCH_SORTS = { best: "Best match", ...SORTS };
  let cur, searchSort = "best";

  // Spoken searches arrive as phrases ("Show me prompts about marketing."), so drop filler and punctuation.
  const FILLER = new Set("a about all an and any are at by can could find for from get give have help i in is it like look looking me my need of on or please prompt related search show some something that the to topic up want with would you".split(" "));
  const wordsOf = t => (t.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(w => w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
  let index;                                    // built on the first search, so opening the app stays quick
  function search(q) {
    index ??= new Map(prompts.map(p => [p.id, { title: wordsOf(p.t), group: wordsOf(`${p.g} ${p.n}`), text: [...new Set(wordsOf(p.x ?? ""))] }]));
    const said = [...new Set(wordsOf(q))], key = said.filter(w => !FILLER.has(w)), words = key.length ? key : said;
    const has = (list, w) => list.some(x => w.length < 3 ? x === w : x.startsWith(w));
    const hits = prompts.map(p => {
      const i = index.get(p.id);
      const points = words.map(w => has(i.title, w) ? 9 : has(i.group, w) ? 4 : has(i.text, w) ? 1 : 0);
      return { p, all: points.every(Boolean), score: points.reduce((a, b) => a + b, 0) };
    }).filter(h => h.score);
    const full = hits.filter(h => h.all);       // every word if possible, otherwise the closest matches
    return (full.length ? full : hits).sort((a, b) => b.score - a.score || a.p.t.localeCompare(b.p.t)).map(h => h.p);
  }

  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids.filter(k => k != null)); return n;
  };
  const row = (id, title, sub, right, onclick, free) => el("button", { id, type: "button", onclick },
    el("span", {}, el("b", { textContent: title }), sub ? el("small", { textContent: sub }) : null),
    right ? el("i", { textContent: right, className: free ? "free" : "" }) : null);

  const select = s => {
    if (s.k === "all") return prompts;
    if (s.k === "free") return prompts.filter(p => p.f);
    if (s.k === "favs") return prompts.filter(p => favs.has(p.id));
    if (s.k === "docs") return docs.filter(d => d.g === "Documents");
    if (s.k === "images") return docs.filter(d => d.g === "Images");
    return prompts.filter(p => p.g === s.k);
  };
  const order = (list, sort) => {
    if (sort === "best") return list;
    const az = (a, b) => a.t.localeCompare(b.t);
    return [...list].sort(sort === "az" ? az : sort === "za" ? (a, b) => az(b, a)
      : sort === "group" ? (a, b) => a.g.localeCompare(b.g) || az(a, b)
      : (a, b) => (b.f || 0) - (a.f || 0) || az(a, b));
  };
  const name = s => ({ all: "All prompts", free: "Free prompts", favs: "My prompts", docs: "Documents", images: "Images" }[s.k] ?? s.k);

  // A prompt opens as a card in the list it came from, so left and right can flip through that list.
  const promptRow = (p, _, list) => row("p-" + p.id, (favs.has(p.id) ? "★ " : "") + p.t, p.g, p.doc ? p.n : p.f ? "Free" : unlocked ? "" : "Members",
    () => go({ s: "item", id: p.id, deck: list.map(x => x.id) }), p.f);

  // Long lists are drawn in sections: the next one is added as the wearer nears the end.
  const PAGE = 250;
  let rest = null;
  function more() {
    if (!rest?.items.length) return false;
    rest.box.append(...rest.items.splice(0, PAGE).map(p => promptRow(p, 0, rest.all)));
    return true;
  }
  const fillRows = (box, all) => { rest = { box, all, items: [...all] }; more(); };
  const find = id => {
    let n = document.getElementById(id);
    while (!n && rest?.items.some(p => "p-" + p.id === id) && more()) n = document.getElementById(id);
    return n;
  };

  function home(s) {
    const open = k => () => go({ s: "list", k });
    const count = k => String(select({ k }).length);
    // A pinch on a text field opens the glasses' own voice and handwriting panel. Pages can't open it
    // themselves, so the mic is part of the field, and Enter must never be cancelled here.
    const field = el("input", { id: "search", type: "text", value: s.q ?? "", placeholder: "Say a topic", autocomplete: "off", enterKeyHint: "search" });
    field.setAttribute("aria-label", "Search prompts by voice or text");
    const mic = el("span", { className: "mic" });
    mic.setAttribute("aria-hidden", "true");
    const scroll = el("div", { className: "scroll" });
    // Under the logo: My prompts, Documents and Images, then Topics with the search box, then the topics.
    const menu = el("div", { className: "menu" },
      row("favs", "My prompts", null, count("favs"), open("favs")),
      ...(key ? [row("docs", "Documents", null, count("docs"), () => { go({ s: "list", k: "docs" }); askDocs(); }),
                 row("images", "Images", null, count("images"), () => { go({ s: "list", k: "images" }); askDocs(); })] : []));
    const find = el("div", { className: "find" }, field, mic);
    const results = el("div", { className: "results" });
    scroll.append(menu, el("h2", { textContent: "Topics" }), find, results);
    const fill = () => {
      const q = cur.q;
      rest = null;
      menu.hidden = !!q;                          // while searching, the results sit right under the box
      if (!q) {
        results.replaceChildren(...topics.map(t => row("t-" + t, t, null, count(t), open(t))),
          el("h2", { textContent: "AI apps" }), ...apps.map(a => row("a-" + a, a, null, count(a), open(a))));
        return;
      }
      const found = order(search(q), searchSort);
      const label = found.length === 1 ? "1 prompt found" : `${found.length} prompts found`;
      say.textContent = label;
      results.replaceChildren(...(found.length ? [
        row("sort", label, null, SEARCH_SORTS[searchSort], () => {
          const keys = Object.keys(SEARCH_SORTS); searchSort = keys[(keys.indexOf(searchSort) + 1) % keys.length];
          render(cur, "sort"); say.textContent = "Sorted: " + SEARCH_SORTS[searchSort];
        })]
        : [el("div", { className: "none", id: "none", tabIndex: 0, textContent: "No prompts found. Try another topic." })]));
      fillRows(results, found);
    };
    field.addEventListener("input", () => {
      const q = field.value.trim(), next = { s: "home", q };
      if (q === (cur.q ?? "")) return;
      if (q && !cur.q) {                          // Back clears the search
        history.replaceState({ ...cur, at: "search" }, ""); history.pushState(next, "");
      } else history.replaceState(next, "");
      searchSort = "best"; cur = next; fill(); scroll.scrollTop = 0;
    });
    fill();
    app.replaceChildren(el("header", {}, el("h1", { className: "brand" }, el("img", { src: "wordmark.svg", alt: "AI SKILL TEAM" }))), scroll);
  }
  function list(s) {
    const items = order(select(s), sort);
    const sorter = row("sort", "Sort", null, SORTS[sort], () => {
      const keys = Object.keys(SORTS); sort = keys[(keys.indexOf(sort) + 1) % keys.length]; save("sort", sort);
      render(s, "sort"); say.textContent = "Sorted: " + SORTS[sort];
    });
    const creator = row("create", "Create prompt", null, "+", () => go({ s: "create" }));
    const scroll = el("div", { className: "scroll" }, ...(s.k === "favs" ? [creator] : items.length > 1 ? [sorter] : []),
        ...(items.length ? [] : [el("div", { className: "none", id: "none", tabIndex: 0,
          textContent: s.k === "favs" ? "Nothing in My prompts yet. Choose Create prompt, or open any prompt and choose Add to My prompts."
            : (s.k === "docs" || s.k === "images") && diag.key === "wrong" ? "This app's private key doesn't match. Remove Prompt Library and add it again with your private link."
            : s.k === "docs" ? `No documents yet. Put files in the AI SKILL TEAM Documents folder in your home folder on your Mac. (${(document.querySelector("meta[name=build]")?.content ?? "").slice(8, 12)} · ${key ? "key" : "no key"} · prompts ${diag.lib} · list ${diag.bundle})`
            : s.k === "images" ? docsNote ?? "No images yet. Put pictures in the AI SKILL TEAM Images folder in your home folder on your Mac."
            : "No prompts found. Go back and try another word." })]));
    fillRows(scroll, items);
    app.replaceChildren(el("header", {}, el("h1", { textContent: name(s) }), el("span", { textContent: String(items.length) })), scroll);
  }
  // Create prompt: one field to speak or write into. When it has text, Enhance prompt (Claude on the
  // owner's Mac rewrites it into an expert prompt, to review) and Save prompt appear.
  function create(s) {
    const text = el("textarea", { id: "c-text", placeholder: "Tap here to write or speak your prompt", rows: 6, value: s.x ?? "" });
    text.setAttribute("aria-label", "Your prompt");
    let title = s.title ?? "", original = s.original ?? null;
    const field = el("label", { className: "field" }, text);
    const nameOf = x => title || x.split(/\s+/).slice(0, 6).join(" ") + (x.split(/\s+/).length > 6 ? "…" : "");
    const saveIt = () => {
      if (listening) stopTalk("");
      const x = text.value.trim();
      if (!x) { say.textContent = "Speak or write your prompt first."; focus(text); return; }
      const p = { id: "mine-" + Date.now().toString(36), t: nameOf(x), g: "My prompts", x, n: "Created by you", own: true };
      mine.push(p); prompts.push(p); keepMine();
      favs.add(p.id); save("favs", [...favs]);
      const next = { s: "item", id: p.id, deck: order(select({ k: "favs" }), sort).map(q => q.id) };
      history.replaceState(next, ""); render(next, "text");      // Back returns to My prompts
      say.textContent = "Saved to My prompts";
    };
    const enhanceIt = async () => {
      const x = text.value.trim();
      if (!x) { say.textContent = "Speak or write your prompt first."; focus(text); return; }
      if (!key) { say.textContent = "Enhance needs your computer, which these glasses aren't linked to."; return; }
      if (listening) stopTalk("");
      better.disabled = true; better.textContent = "Enhancing…"; say.textContent = "Enhancing your prompt";
      let m = null;
      try {
        const h = await link(), n = crypto.randomUUID();
        m = await new Promise(ok => { waiting.set(n, ok); setTimeout(() => ok(null), 60000);
          h.send({ type: "enhance?", n, x, ts: Date.now() }).catch(() => ok(null)); });
        waiting.delete(n);
      } catch { m = null; }
      if (!document.contains(text)) return;           // the wearer left this screen
      better.disabled = false; better.textContent = "Enhance prompt";
      if (!m?.ok) { say.textContent = m ? "Couldn't enhance it this time. You can still save it." : "No answer from your computer. You can still save it."; return; }
      original ??= x; title = m.title || title; text.value = m.text;
      history.replaceState({ ...cur, x: m.text, title, original }, "");
      show(); focus(text); text.scrollTop = 0;
      say.textContent = "Enhanced. Read it over, then save it.";
    };
    const better = el("button", { id: "c-enhance", type: "button", textContent: "Enhance prompt", onclick: enhanceIt });
    const keep = el("button", { id: "c-save", type: "button", textContent: "Save prompt", onclick: saveIt });
    const undo = el("button", { id: "c-undo", type: "button", textContent: "Use my original", onclick: () => {
      text.value = original; original = null; title = "";
      history.replaceState({ ...cur, x: text.value, title: "", original: null }, ""); show(); focus(text);
    } });
    // Speak: the glasses' speech recognition inside this window, listening until tapped again
    // (Meta's dictation panel stops after a short pause). Words are added to what's in the box.
    const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
    let rec = null, listening = false, base = "";
    const report = err => link().then(h => h.send({ type: "diag", n: crypto.randomUUID(), what: "speech", err: String(err).slice(0, 120), ts: Date.now() })).catch(() => {});
    const talk = el("button", { id: "c-talk", type: "button", textContent: "Speak", onclick: () => listening ? stopTalk() : startTalk() });
    function stopTalk(note) {
      listening = false; try { rec?.stop(); } catch { /* already stopped */ }
      talk.textContent = "Speak"; talk.classList.remove("live"); say.textContent = note ?? "Stopped listening";
    }
    function listen() {
      rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
      let done = "";
      rec.onresult = e => {
        let now = ""; done = "";
        for (const r of e.results) (r.isFinal ? (done += r[0].transcript) : (now += r[0].transcript));
        text.value = (base + " " + done + now).replace(/\s+/g, " ").trim(); show();
        text.scrollTop = text.scrollHeight;
      };
      rec.onerror = e => {
        report(e.error);
        if (["not-allowed", "service-not-allowed", "audio-capture", "network", "language-not-supported"].includes(e.error)) {
          stopTalk(e.error === "not-allowed" || e.error === "service-not-allowed" ? "The glasses didn't allow listening here. Tap the box to use Meta's dictation instead."
            : "Listening isn't working right now. Tap the box to use Meta's dictation instead.");
        }
      };
      rec.onend = () => {                             // it stops by itself after silence: carry on until tapped
        base = (base + " " + done).replace(/\s+/g, " ").trim();
        if (listening && document.contains(talk)) setTimeout(() => { if (listening) try { listen(); } catch (e) { report(e?.message ?? e); stopTalk(); } }, 150);
      };
      for (const ev of ["start", "audiostart", "speechstart", "nomatch"]) rec.addEventListener(ev, () => { heard.push(ev); if (ev === "audiostart") gotAudio = true; });
      rec.start();
    }
    let heard = [], gotAudio = false;
    function startTalk() {
      base = text.value.trim(); listening = true;
      talk.textContent = "Listening… tap to stop"; talk.classList.add("live"); say.textContent = "Listening";
      heard = []; gotAudio = false;
      try { listen(); } catch (e) { report(e?.message ?? e); stopTalk("Listening isn't available here. Tap the box to use Meta's dictation instead."); return; }
      setTimeout(async () => {                         // nothing from the microphone: find out why, for troubleshooting
        if (!listening || gotAudio) return;
        let mic = "untried";
        try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); mic = "allowed"; st.getTracks().forEach(t => t.stop()); }
        catch (e) { mic = String(e?.name ?? e); }
        report("no audio after 4s; events: " + (heard.join(",") || "none") + "; mic: " + mic);
      }, 4000);
    }
    const choices = el("div", { className: "choices" });
    const show = () => {                              // the options pop up once there's a prompt
      choices.replaceChildren(better, keep, ...(original != null ? [undo] : []));
    };
    // Meta's dictation stops after a pause and may hand back only the new words. Each tap on the box
    // continues the prompt: what was already there is kept, and the new words are added after it.
    let before = "";
    text.addEventListener("focus", () => { before = text.value.trim(); });
    // Nothing on the page changes while the wearer is speaking (changes can end the dictation early):
    // the buttons are always there, and earlier words are only added back once the panel closes.
    const carryOn = () => {
      const now = text.value.trim();
      if (before && now && !now.startsWith(before.slice(0, 12)) && !before.includes(now)) text.value = before + " " + now;
      before = text.value.trim();
    };
    text.addEventListener("change", carryOn); text.addEventListener("blur", carryOn);
    // Troubleshooting: a timeline of what the dictation panel does to the box, sent to the owner's Mac.
    const t0 = Date.now(), trail = [];
    let flushT = null;
    const note = (what, extra = "") => {             // sent at once, and kept until sent (the page may be paused or closed)
      const line = `${new Date().toISOString().slice(11, 22)} ${what} ${text.value.length}${extra}`;
      const kept = load("dtrail", []); kept.push(line); save("dtrail", kept.slice(-200));
      link().then(h => h.send({ type: "diag", n: crypto.randomUUID(), what: "dictation", lines: [line], ts: Date.now() })).then(() => {
        save("dtrail", load("dtrail", []).filter(l => l !== line));
      }).catch(() => {});
    };
    for (const ev of ["focus", "blur", "input", "change", "compositionstart", "compositionend", "beforeinput", "pointerdown", "click", "keydown"])
      text.addEventListener(ev, e => note(ev, e.inputType ? " " + e.inputType : e.key ? " " + e.key : ""));
    document.addEventListener("visibilitychange", () => document.contains(text) && note("visibility", " " + document.visibilityState));
    addEventListener("blur", () => document.contains(text) && note("window-blur")); addEventListener("focus", () => document.contains(text) && note("window-focus"));
    note("screen-open", " " + renderWhy.slice(0, 120));
    addEventListener("pagehide", () => document.contains(text) && note("pagehide"));
    // Keep listening: when the panel closes after new words, try to open it again on the same box
    // (Meta's panel stops at a pause). It ends when a turn adds nothing, or the wearer leaves.
    let lastLen = 0, again = 0;
    text.addEventListener("change", () => {
      const len = text.value.trim().length;
      if (len > lastLen && again < 20 && document.contains(text)) {
        again++; lastLen = len;
        setTimeout(() => { if (document.contains(text)) { text.blur(); text.focus(); text.setSelectionRange(text.value.length, text.value.length); text.click(); } }, 250);
      } else { lastLen = len; }
    });
    show();
    const tip = el("p", { className: "hint", id: "c-tip", tabIndex: 0, textContent: "Tap the box when you're ready to talk. Paused too long? Tap it again and keep talking. Your words are added on." });
    const scroll = el("div", { className: "scroll create" }, field, tip, choices);
    app.replaceChildren(el("header", {}, el("h1", { textContent: "Create prompt" })), scroll);
  }
  function item(s) {
    const p = byId(s.id);
    if (!p) { cur = { s: "home" }; return home(cur); }
    const body = el("div", { className: "text", id: "text", tabIndex: 0 });
    body.setAttribute("role", "region"); body.setAttribute("aria-label", "Prompt");
    (p.doc ? []
      : p.x ? p.x.split(/\n+/) : ["This prompt is for members.", "Join or sign in at aiskillteam.com on your phone or computer to read it."])
      .forEach(t => body.append(el("p", { textContent: t })));
    const dock = el("div", { className: "dock" });
    const label = () => p.own ? "Delete this prompt" : favs.has(p.id) ? "★ Remove from My prompts" : "Add to My prompts";
    const fav = el("button", { id: "fav", type: "button", textContent: label(), onclick: () => {
      if (p.own) {                                  // a prompt you made is deleted, after a second press to confirm
        if (fav.dataset.sure !== "1") { fav.dataset.sure = "1"; fav.textContent = "Press again to delete"; say.textContent = fav.textContent; return; }
        mine.splice(mine.indexOf(p), 1); prompts.splice(prompts.indexOf(p), 1); keepMine();
        favs.delete(p.id); save("favs", [...favs]); say.textContent = "Prompt deleted"; history.back(); return;
      }
      favs.has(p.id) ? favs.delete(p.id) : favs.add(p.id); save("favs", [...favs]);
      fav.textContent = label(); say.textContent = favs.has(p.id) ? "Added to My prompts" : "Removed from My prompts";
    } });
    app.replaceChildren(el("header", {}, el("h1", { textContent: p.t }),
        s.deck?.length > 1 ? el("span", { id: "place", textContent: `‹ ${s.deck.indexOf(p.id) + 1} of ${s.deck.length} ›` }) : null),
      el("div", { className: "where", textContent: p.doc ? `${p.n} · double pinch to attach` : p.own ? "Created by you" : `${p.g} · ${p.n}` }), body, dock);
    if (p.doc) showPreview(p, body);
    if (key && (p.x || p.doc)) {
      const use = el("button", { id: "use", type: "button", textContent: "Send to computer", onclick: () => sendTo(p, "computer", use) });
      dock.prepend(use);
    }
    if (!p.doc) dock.append(fav);
  }
  function byId(id) { return prompts.find(x => x.id === id) ?? docs.find(x => x.id === id); }

  function flip(step) {
    const { deck, id } = cur;
    if (!(deck?.length > 1)) return;
    const next = { ...cur, id: deck[(deck.indexOf(id) + step + deck.length) % deck.length] };
    history.replaceState(next, "");               // Back still returns to the list
    render(next, document.activeElement?.id === "fav" ? "fav" : "text");
    const p = byId(next.id);
    say.textContent = `${p.t}, ${deck.indexOf(p.id) + 1} of ${deck.length}`;
  }

  const stops = () => [...app.querySelectorAll("button,input,[tabindex='0']")];
  const focus = n => { if (n) { n.focus({ preventScroll: true }); app.querySelector(".on")?.classList.remove("on"); n.classList.add("on"); n.scrollIntoView({ block: "nearest" }); } };
  let renderWhy = "";
  function render(s, focusId) {
    renderWhy = (new Error().stack ?? "").split("\n").slice(2, 4).map(l => l.trim().replace(/\(?https?:\/\/[^/]+\/[^:]*:/, "@")).join(" < ");
    cur = s; rest = null; ({ home, list, item, create }[s.s] ?? home)(s);
    // On Create prompt the box isn't selected at first: selecting it opens Meta's dictation at once,
    // which would start listening (and time out) before the wearer is ready.
    focus((focusId && find(focusId)) || (s.s === "create" && find("c-tip")) || stops().find(n => n.id !== "sort") || stops()[0]);
  }
  function go(next) {
    history.replaceState({ ...cur, at: document.activeElement?.id }, "");
    history.pushState(next, ""); render(next);
  }
  // :focus styles can be off until the page first gets input, so mark the selection ourselves
  addEventListener("focusin", e => { app.querySelector(".on")?.classList.remove("on"); e.target.classList.add("on"); });
  addEventListener("popstate", e => { const s = e.state ?? { s: "home" };
    const row = cur.s === "item" && "p-" + cur.id; render(s, s.at);
    if (row) focus(find(row)); // land on the card last viewed
  });
  addEventListener("scroll", e => {
    const b = e.target;
    if (rest && b.contains?.(rest.box) && b.scrollHeight - b.scrollTop - b.clientHeight < 1500) more();
  }, true);
  let touch, pinch = null;
  addEventListener("touchstart", e => { touch = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
  addEventListener("touchend", e => {
    if (!touch || cur.s !== "item") return;
    const x = e.changedTouches[0].clientX - touch.clientX, y = e.changedTouches[0].clientY - touch.clientY;
    if (Math.abs(x) > 60 && Math.abs(x) > 2 * Math.abs(y)) flip(x < 0 ? 1 : -1);
  });
  addEventListener("keydown", e => {
    const a = document.activeElement;
    if (e.key === "Escape") { e.preventDefault(); if (cur.s !== "home") history.back(); return; }
    if (cur.s === "item") {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); flip(e.key === "ArrowRight" ? 1 : -1); return; }
      if (e.key === "Enter" && a?.id === "text") {
        e.preventDefault(); if (e.repeat) return;
        const use = document.getElementById("use");
        if (!use) return;                           // one pinch does nothing; two quick pinches send it to the computer
        if (pinch) { clearTimeout(pinch); pinch = null; use.click(); return; }
        pinch = setTimeout(() => { pinch = null; }, 450);
        return;
      }
    }
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    if ((a?.id === "search" || a?.id === "c-text") && (e.key === "ArrowLeft" || e.key === "ArrowRight") && a.value) return;
    if (a?.id === "c-text" && a.value && a.scrollHeight > a.clientHeight && (dir > 0 ? a.selectionEnd < a.value.length : a.selectionStart > 0)) return;
    e.preventDefault();
    if (a?.id === "text") {                       // long prompts scroll before focus moves on
      const room = dir > 0 ? a.scrollHeight - a.clientHeight - a.scrollTop : a.scrollTop;
      if (room > 2) { a.scrollTop += dir * 150; return; }
    }
    let all = stops(), i = all.indexOf(a);
    if (dir > 0 && i >= all.length - 10 && more()) all = stops();
    const n = all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + dir))];
    focus(n); if (n === all[0]) n.closest(".scroll")?.scrollTo(0, 0);
  });

  if (key) link().then(() => setTimeout(() => { if (!docsTs) askDocs(); }, 3000)).catch(() => {});
  if (key && load("dtrail", []).length) link().then(h => h.send({ type: "diag", n: crypto.randomUUID(), what: "dictation-kept", lines: load("dtrail", []), ts: Date.now() }))
    .then(() => save("dtrail", [])).catch(() => {});   // the kept list usually arrives first
  const view = new URLSearchParams(location.search).get("view");
  if (!history.state && view === "free") {        // opened from the widget: Back still reaches home
    history.replaceState({ s: "home", at: "free" }, ""); history.pushState({ s: "list", k: "free" }, "");
  }
  // After an automatic update the app reopens on the screen the wearer was on.
  try { const back = JSON.parse(sessionStorage.getItem("resume")); sessionStorage.removeItem("resume"); if (back?.s) history.replaceState(back, ""); } catch { /* none */ }
  const first = history.state?.s ? history.state : { s: "home" };
  if (first.s === "item" && !prompts.some(p => p.id === first.id)) {   // reopened on a member prompt: wait for it
    app.textContent = "Opening your library…"; await opening;
  }
  render(first, first.at);
  if (await opening) {
    // My prompts starts with a starter set, once: the free prompts and the first prompt of each topic.
    if (!favs.size && !load("seeded", false)) {
      const pick = [...prompts.filter(p => p.f), ...topics.map(t => prompts.find(p => p.g === t && !p.f)).filter(Boolean)].slice(0, 15);
      pick.forEach(p => favs.add(p.id)); save("favs", [...favs]); save("seeded", true);
    }
    index = undefined;                          // the search index must include the new prompts
    const at = document.activeElement, field = at?.id === "search" ? [at.selectionStart, at.selectionEnd] : null;
    if (cur.s === "home" || cur.s === "list") render(cur, at?.id);   // never redraw a screen being typed or dictated into
    if (field) document.getElementById("search")?.setSelectionRange(...field);
    link().catch(() => {});
  }

  // Updates arrive by themselves: version.json names the newest build, and when it differs from the one
  // running, the app reopens at a fresh address (so no saved copy is reused) on the same screen.
  const build = document.querySelector("meta[name=build]")?.content;
  let updating = false;
  async function checkUpdate() {
    if (updating || !build) return;
    try {
      const { v } = await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json();
      if (!v || v === build || document.activeElement?.id === "search" && document.activeElement.value) return;
      if (cur?.s === "create") return;            // never reload while a prompt is being dictated or written
      updating = true;
      sessionStorage.setItem("resume", JSON.stringify({ ...cur, at: document.activeElement?.id }));
      location.reload();                          // the page's starter loads the newest build's files
    } catch { /* offline: try again later */ }
  }
  setInterval(checkUpdate, 30000);
  bundle(); setInterval(bundle, 30000);
  addEventListener("visibilitychange", checkUpdate);
  setTimeout(checkUpdate, 3000);
})();
