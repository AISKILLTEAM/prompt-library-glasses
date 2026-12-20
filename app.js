(async () => {
  const { topics, apps, prompts } = window.LIBRARY;
  const app = document.getElementById("app"), say = document.getElementById("say");
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
  let favs = new Set(load("favs", [])), sort = load("sort", "free");
  // The owner's private link ends in #k=<key>. It decrypts the member prompts on this device only.
  // The key is remembered here, so the widget and later launches stay unlocked.
  let unlocked = false;
  async function unlock(key) {
    try {
      const bytes = b => Uint8Array.from(atob(b.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const k = await crypto.subtle.importKey("raw", bytes(key), "AES-GCM", false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(window.VAULT.iv) }, k, bytes(window.VAULT.data));
      const texts = JSON.parse(new TextDecoder().decode(plain));
      for (const p of prompts) p.x = texts[p.id] ?? p.x;
      return true;
    } catch { return false; }
  }
  const linkKey = new URLSearchParams(location.hash.slice(1)).get("k");
  if (linkKey) history.replaceState(history.state, "", location.pathname + location.search);
  if (linkKey && await unlock(linkKey)) { unlocked = true; save("key", linkKey); }
  else { const saved = load("key", null); unlocked = !!saved && await unlock(saved); }

  const SORTS = { free: "Free first", az: "A to Z", za: "Z to A", group: "By topic or app" };
  let cur;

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
    if (s.k === "search") {
      const words = s.q.toLowerCase().split(/\s+/).filter(Boolean);
      return prompts.filter(p => { const h = `${p.t} ${p.g} ${p.n}`.toLowerCase(); return words.every(w => h.includes(w)); });
    }
    return prompts.filter(p => p.g === s.k);
  };
  const order = list => {
    const az = (a, b) => a.t.localeCompare(b.t);
    return [...list].sort(sort === "az" ? az : sort === "za" ? (a, b) => az(b, a)
      : sort === "group" ? (a, b) => a.g.localeCompare(b.g) || az(a, b)
      : (a, b) => (b.f || 0) - (a.f || 0) || az(a, b));
  };
  const name = s => ({ all: "All prompts", free: "Free prompts", favs: "Favorites", search: `“${s.q}”` }[s.k] ?? s.k);

  function home() {
    const open = k => () => go({ s: "list", k });
    const search = el("input", { id: "search", type: "search", placeholder: "Search prompts", autocomplete: "off", enterKeyHint: "search" });
    search.setAttribute("aria-label", "Search prompts");
    const submit = () => { const q = search.value.trim(); if (q) go({ s: "list", k: "search", q }); };
    search.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    const count = k => String(select({ k }).length);
    const scroll = el("div", { className: "scroll" },
      row("all", "All prompts", null, count("all"), open("all")),
      row("free", "Free prompts", null, count("free"), open("free"), true),
      row("favs", "Favorites", null, count("favs"), open("favs")),
      search,
      el("h2", { textContent: "Topics" }), ...topics.map(t => row("t-" + t, t, null, count(t), open(t))),
      el("h2", { textContent: "AI apps" }), ...apps.map(a => row("a-" + a, a, null, count(a), open(a))));
    app.replaceChildren(el("header", {}, el("h1", { textContent: "Prompt Library" }), unlocked ? el("span", { id: "unlocked", textContent: "Unlocked" }) : null), scroll);
  }
  function list(s) {
    const items = order(select(s));
    const sorter = row("sort", "Sort", null, SORTS[sort], () => {
      const keys = Object.keys(SORTS); sort = keys[(keys.indexOf(sort) + 1) % keys.length]; save("sort", sort);
      render(s, "sort"); say.textContent = "Sorted: " + SORTS[sort];
    });
    const rows = items.map(p => row("p-" + p.id, (favs.has(p.id) ? "★ " : "") + p.t, p.g, p.f ? "Free" : unlocked ? "" : "Members",
      () => go({ s: "item", id: p.id }), p.f));
    app.replaceChildren(
      el("header", {}, el("h1", { textContent: name(s) }), el("span", { textContent: String(items.length) })),
      el("div", { className: "scroll" }, ...(items.length > 1 ? [sorter] : []), ...rows,
        ...(items.length ? [] : [el("div", { className: "none", id: "none", tabIndex: 0,
          textContent: s.k === "favs" ? "No favorites yet. Open a prompt and choose Add to favorites." : "No prompts found. Go back and try another word." })])));
  }
  function item(s) {
    const p = prompts.find(x => x.id === s.id);
    if (!p) return home();
    const body = el("div", { className: "text", id: "text", tabIndex: 0 });
    body.setAttribute("role", "region"); body.setAttribute("aria-label", "Prompt");
    (p.x ? p.x.split(/\n+/) : ["This prompt is for members.", "Join or sign in at aiskillteam.com on your phone or computer to read it."])
      .forEach(t => body.append(el("p", { textContent: t })));
    const label = () => favs.has(p.id) ? "★ Remove favorite" : "Add to favorites";
    const fav = el("button", { id: "fav", type: "button", textContent: label(), onclick: () => {
      favs.has(p.id) ? favs.delete(p.id) : favs.add(p.id); save("favs", [...favs]);
      fav.textContent = label(); say.textContent = favs.has(p.id) ? "Added to favorites" : "Removed from favorites";
    } });
    app.replaceChildren(el("header", {}, el("h1", { textContent: p.t })),
      el("div", { className: "where", textContent: `${p.g} · ${p.n}` }), body, el("div", { className: "dock" }, fav));
  }

  const stops = () => [...app.querySelectorAll("button,input,[tabindex='0']")];
  const focus = n => { if (n) { n.focus({ preventScroll: true }); app.querySelector(".on")?.classList.remove("on"); n.classList.add("on"); n.scrollIntoView({ block: "nearest" }); } };
  function render(s, focusId) {
    cur = s; ({ home, list, item }[s.s] ?? home)(s);
    focus((focusId && document.getElementById(focusId)) || stops().find(n => n.id !== "sort") || stops()[0]);
  }
  function go(next) {
    history.replaceState({ ...cur, at: document.activeElement?.id }, "");
    history.pushState(next, ""); render(next);
  }
  // :focus styles can be off until the page first gets input, so mark the selection ourselves
  addEventListener("focusin", e => { app.querySelector(".on")?.classList.remove("on"); e.target.classList.add("on"); });
  addEventListener("popstate", e => { const s = e.state ?? { s: "home" }; render(s, s.at); });
  addEventListener("keydown", e => {
    const a = document.activeElement;
    if (e.key === "Escape") { e.preventDefault(); if (cur.s !== "home") history.back(); return; }
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!dir) return;
    if (a?.id === "search" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && a.value) return;
    e.preventDefault();
    if (a?.id === "text") {                       // long prompts scroll before focus moves on
      const room = dir > 0 ? a.scrollHeight - a.clientHeight - a.scrollTop : a.scrollTop;
      if (room > 2) { a.scrollTop += dir * 150; return; }
    }
    const all = stops(), i = all.indexOf(a);
    const n = all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + dir))];
    focus(n); if (n === all[0]) n.closest(".scroll")?.scrollTo(0, 0);
  });

  const view = new URLSearchParams(location.search).get("view");
  if (!history.state && view === "free") {        // opened from the widget: Back still reaches home
    history.replaceState({ s: "home", at: "free" }, ""); history.pushState({ s: "list", k: "free" }, "");
  }
  const first = history.state?.s ? history.state : { s: "home" };
  render(first, first.at);
})();
