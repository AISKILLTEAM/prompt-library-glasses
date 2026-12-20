(async () => {
  const { topics, apps, prompts } = window.LIBRARY;
  const app = document.getElementById("app"), say = document.getElementById("say");
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
  let favs = new Set(load("favs", [])), sort = load("sort", "free");
  // The owner's private link ends in #k=<key>. It decrypts the member prompts on this device only.
  // The key is remembered here, so the widget and later launches stay unlocked.
  let unlocked = false;
  // The collection is a large file, so only devices with a key download it, and they keep a copy:
  // later launches open from that copy at once and fetch a fresh one quietly for next time.
  async function vault() {
    const url = "library.js?v=4", parse = t => JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
    let box = null; try { box = await caches.open("vault"); } catch { /* no storage here */ }
    const saved = await box?.match(url).catch(() => null);
    const fresh = () => fetch(url, { cache: "no-cache" }).then(async r => {
      if (!r.ok) throw new Error("library " + r.status);
      const t = await r.text(); box?.put(url, new Response(t)).catch(() => {}); return t;
    });
    if (saved) {
      try { const v = parse(await saved.text()); setTimeout(() => fresh().catch(() => {}), 5000); return v; }
      catch { /* damaged copy: use a fresh one */ }
    }
    return parse(await fresh());
  }
  async function unlock(key) {
    try {
      const v = await vault();
      const bytes = b => Uint8Array.from(atob(b.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const k = await crypto.subtle.importKey("raw", bytes(key), "AES-GCM", false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(v.iv) }, k, bytes(v.data));
      const { texts, extra } = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
      for (const p of prompts) p.x = texts[p.id] ?? p.x;
      prompts.push(...extra);
      topics.push(...[...new Set(extra.map(p => p.g))].filter(g => !topics.includes(g) && !apps.includes(g)).sort());
      return true;
    } catch { return false; }
  }
  const linkKey = new URLSearchParams(location.hash.slice(1)).get("k");
  if (linkKey) history.replaceState(history.state, "", location.pathname + location.search);
  // The menu shows at once with the free prompts; the full collection is unlocked meanwhile.
  let key = null;
  const opening = (async () => {
    if (linkKey && await unlock(linkKey)) { unlocked = true; key = linkKey; save("key", linkKey); }
    else { const saved = load("key", null); unlocked = !!saved && await unlock(saved); if (unlocked) key = saved; }
    return unlocked;
  })();

  // Send to computer: the AI SKILL TEAM Handoff helper on the owner's computer places the prompt in an
  // open chat box. It never presses Send. Only devices holding the library key can send or read these.
  let handoff = null, waiting = new Map(), heard = new Map();
  const link = async () => {
    if (!handoff && key && window.Handoff) {    // connects ahead of time, so a send goes out at once
      handoff = await Handoff.open(key);
      handoff.listen(m => { if (m?.type === "done") waiting.get(m.n)?.(m); if (m?.type === "got") heard.get(m.n)?.(); });
    }
    return handoff;
  };
  async function sendTo(p, to, button) {
    const show = t => { if (button.isConnected) button.textContent = t; say.textContent = t; };
    show(to === "phone" ? "Sending to your phone…" : "Sending to your computer…");
    try {
      const h = await link(), n = crypto.randomUUID();
      const msg = { type: "use", to, n, id: p.id, app: p.g, title: p.t, ts: Date.now() };
      if (p.x.length < 20000) msg.x = p.x;          // the text travels with it, encrypted
      let got = false;
      const done = new Promise(ok => {
        waiting.set(n, ok);
        heard.set(n, () => { got = true; show(`Placing it in ${p.g}…`); setTimeout(() => ok(null), 25000); });   // a new chat tab can take a while
        setTimeout(() => { if (!got) ok(null); }, 6000);
      });
      await h.send(msg, { keep: to === "phone" });   // the phone may open the tray later, so its copy is kept
      const m = await done; waiting.delete(n); heard.delete(n);
      show(to === "phone"
        ? (m ? "On your phone. Tap Copy in Prompt Tray." : "Sent. Open Prompt Tray on your phone to see it.")
        : m?.ok ? `In ${m.where}. Press Enter on your computer.`
        : m ? `Your computer couldn't place it${m.where ? " in " + m.where : ""}.`
        : got ? "Your computer has it. Check the chat window."
        : "No answer. Is your computer on, with the helper running?");
    } catch { show("Couldn't send. Check your connection."); }
    setTimeout(() => { if (button.isConnected) button.textContent = "Send…"; }, 6000);
  }
  // Send asks where to: the computer or the phone. Back closes the choice.
  let closeChoice = null;
  function choose(p, use, dock, fav) {
    const back = () => { closeChoice = null; dock.replaceChildren(use, fav); focus(use); };
    const pick = to => () => { back(); sendTo(p, to, use); };
    dock.replaceChildren(el("button", { id: "to-computer", type: "button", textContent: "Send to computer", onclick: pick("computer") }),
      el("button", { id: "to-phone", type: "button", textContent: "Send to phone", onclick: pick("phone") }));
    closeChoice = back; focus(document.getElementById("to-computer"));
    say.textContent = "Send to computer or phone?";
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
    return prompts.filter(p => p.g === s.k);
  };
  const order = (list, sort) => {
    if (sort === "best") return list;
    const az = (a, b) => a.t.localeCompare(b.t);
    return [...list].sort(sort === "az" ? az : sort === "za" ? (a, b) => az(b, a)
      : sort === "group" ? (a, b) => a.g.localeCompare(b.g) || az(a, b)
      : (a, b) => (b.f || 0) - (a.f || 0) || az(a, b));
  };
  const name = s => ({ all: "All prompts", free: "Free prompts", favs: "Favorites" }[s.k] ?? s.k);

  // A prompt opens as a card in the list it came from, so left and right can flip through that list.
  const promptRow = (p, _, list) => row("p-" + p.id, (favs.has(p.id) ? "★ " : "") + p.t, p.g, p.f ? "Free" : unlocked ? "" : "Members",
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
    const fill = () => {
      const q = cur.q;
      scroll.scrollTop = 0; rest = null;
      if (!q) {
        scroll.replaceChildren(
          row("all", "All prompts", null, count("all"), open("all")),
          row("free", "Free prompts", null, count("free"), open("free"), true),
          row("favs", "Favorites", null, count("favs"), open("favs")),
          el("h2", { textContent: "Topics" }), ...topics.map(t => row("t-" + t, t, null, count(t), open(t))),
          el("h2", { textContent: "AI apps" }), ...apps.map(a => row("a-" + a, a, null, count(a), open(a))));
        return;
      }
      const found = order(search(q), searchSort);
      const label = found.length === 1 ? "1 prompt found" : `${found.length} prompts found`;
      say.textContent = label;
      scroll.replaceChildren(...(found.length ? [
        row("sort", label, null, SEARCH_SORTS[searchSort], () => {
          const keys = Object.keys(SEARCH_SORTS); searchSort = keys[(keys.indexOf(searchSort) + 1) % keys.length];
          render(cur, "sort"); say.textContent = "Sorted: " + SEARCH_SORTS[searchSort];
        })]
        : [el("div", { className: "none", id: "none", tabIndex: 0, textContent: "No prompts found. Try another topic." })]));
      fillRows(scroll, found);
    };
    field.addEventListener("input", () => {
      const q = field.value.trim(), next = { s: "home", q };
      if (q === (cur.q ?? "")) return;
      if (q && !cur.q) {                          // Back clears the search
        history.replaceState({ ...cur, at: "search" }, ""); history.pushState(next, "");
      } else history.replaceState(next, "");
      searchSort = "best"; cur = next; fill();
    });
    fill();
    app.replaceChildren(el("header", {}, el("h1", { textContent: "Prompt Library" }), unlocked ? el("span", { id: "unlocked", textContent: "Unlocked" }) : null),
      el("div", { className: "find" }, field, mic), scroll);
  }
  function list(s) {
    const items = order(select(s), sort);
    const sorter = row("sort", "Sort", null, SORTS[sort], () => {
      const keys = Object.keys(SORTS); sort = keys[(keys.indexOf(sort) + 1) % keys.length]; save("sort", sort);
      render(s, "sort"); say.textContent = "Sorted: " + SORTS[sort];
    });
    const scroll = el("div", { className: "scroll" }, ...(items.length > 1 ? [sorter] : []),
        ...(items.length ? [] : [el("div", { className: "none", id: "none", tabIndex: 0,
          textContent: s.k === "favs" ? "No favorites yet. Open a prompt and choose Add to favorites." : "No prompts found. Go back and try another word." })]));
    fillRows(scroll, items);
    app.replaceChildren(el("header", {}, el("h1", { textContent: name(s) }), el("span", { textContent: String(items.length) })), scroll);
  }
  function item(s) {
    const p = prompts.find(x => x.id === s.id);
    if (!p) { cur = { s: "home" }; return home(cur); }
    const body = el("div", { className: "text", id: "text", tabIndex: 0 });
    body.setAttribute("role", "region"); body.setAttribute("aria-label", "Prompt");
    (p.x ? p.x.split(/\n+/) : ["This prompt is for members.", "Join or sign in at aiskillteam.com on your phone or computer to read it."])
      .forEach(t => body.append(el("p", { textContent: t })));
    const dock = el("div", { className: "dock" });
    const label = () => favs.has(p.id) ? "★ Remove favorite" : "Add to favorites";
    const fav = el("button", { id: "fav", type: "button", textContent: label(), onclick: () => {
      favs.has(p.id) ? favs.delete(p.id) : favs.add(p.id); save("favs", [...favs]);
      fav.textContent = label(); say.textContent = favs.has(p.id) ? "Added to favorites" : "Removed from favorites";
    } });
    app.replaceChildren(el("header", {}, el("h1", { textContent: p.t }),
        s.deck?.length > 1 ? el("span", { id: "place", textContent: `‹ ${s.deck.indexOf(p.id) + 1} of ${s.deck.length} ›` }) : null),
      el("div", { className: "where", textContent: `${p.g} · ${p.n}` }), body, dock);
    if (key && p.x) {
      const use = el("button", { id: "use", type: "button", textContent: "Send…", onclick: () => choose(p, use, dock, fav) });
      dock.prepend(use);
    }
    dock.append(fav);
  }

  function flip(step) {
    const { deck, id } = cur;
    if (!(deck?.length > 1)) return;
    const next = { ...cur, id: deck[(deck.indexOf(id) + step + deck.length) % deck.length] };
    history.replaceState(next, "");               // Back still returns to the list
    render(next, document.activeElement?.id === "fav" ? "fav" : "text");
    const p = prompts.find(x => x.id === next.id);
    say.textContent = `${p.t}, ${deck.indexOf(p.id) + 1} of ${deck.length}`;
  }

  const stops = () => [...app.querySelectorAll("button,input,[tabindex='0']")];
  const focus = n => { if (n) { n.focus({ preventScroll: true }); app.querySelector(".on")?.classList.remove("on"); n.classList.add("on"); n.scrollIntoView({ block: "nearest" }); } };
  function render(s, focusId) {
    cur = s; rest = null; closeChoice = null; ({ home, list, item }[s.s] ?? home)(s);
    focus((focusId && find(focusId)) || stops().find(n => n.id !== "sort") || stops()[0]);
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
    if (b === rest?.box && b.scrollHeight - b.scrollTop - b.clientHeight < 1500) more();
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
    if (e.key === "Escape") { e.preventDefault(); if (closeChoice) closeChoice(); else if (cur.s !== "home") history.back(); return; }
    if (cur.s === "item") {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); flip(e.key === "ArrowRight" ? 1 : -1); return; }
      if (e.key === "Enter" && a?.id === "text") {
        e.preventDefault(); if (e.repeat) return;
        const use = document.getElementById("use");
        if (!use) return;                           // one pinch does nothing; two quick pinches ask where to send it
        if (pinch) { clearTimeout(pinch); pinch = null; use.click(); return; }
        pinch = setTimeout(() => { pinch = null; }, 450);
        return;
      }
    }
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    if (a?.id === "search" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && a.value) return;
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

  const view = new URLSearchParams(location.search).get("view");
  if (!history.state && view === "free") {        // opened from the widget: Back still reaches home
    history.replaceState({ s: "home", at: "free" }, ""); history.pushState({ s: "list", k: "free" }, "");
  }
  const first = history.state?.s ? history.state : { s: "home" };
  if (first.s === "item" && !prompts.some(p => p.id === first.id)) {   // reopened on a member prompt: wait for it
    app.textContent = "Opening your library…"; await opening;
  }
  render(first, first.at);
  if (await opening) {
    index = undefined;                          // the search index must include the new prompts
    const at = document.activeElement, field = at?.id === "search" ? [at.selectionStart, at.selectionEnd] : null;
    render(cur, at?.id);
    if (field) document.getElementById("search")?.setSelectionRange(...field);
    link().catch(() => {});
  }
})();
