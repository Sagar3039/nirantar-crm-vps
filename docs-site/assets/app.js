/* Inasuitcase help center: theme toggle, search box suggestions and the /search/ page. Everything works without it. */
(function () {
  "use strict";
  var root = document.documentElement;

  // Light / dark. Follows the system until the reader picks one.
  var themeBtn = document.querySelector(".theme-btn");
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var current = root.dataset.theme || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      var next = current === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("docs-theme", next); } catch (e) { /* private mode */ }
    });
  }

  // Topics menu on small screens: without JavaScript the #nav link opens it (CSS :target); with it, toggle in place.
  var menuBtn = document.querySelector(".menu-btn"), sidebar = document.getElementById("nav");
  if (menuBtn && sidebar) {
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.addEventListener("click", function (e) {
      e.preventDefault();
      var open = !sidebar.classList.contains("is-open");
      sidebar.classList.toggle("is-open", open);
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    var closeLink = sidebar.querySelector(".sidebar__close");
    if (closeLink) closeLink.addEventListener("click", function (e) {
      e.preventDefault();
      sidebar.classList.remove("is-open");
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.focus();
    });
  }

  // Search index (loaded on first use).
  var input = document.getElementById("q");
  var indexUrl = input && input.getAttribute("data-index");
  var indexPromise = null;
  function loadIndex() {
    if (!indexPromise) {
      indexPromise = fetch(indexUrl).then(function (r) { return r.json(); }).catch(function () { indexPromise = null; return []; });
    }
    return indexPromise;
  }

  function terms(q) {
    return q.toLowerCase().split(/[^a-z0-9+]+/).filter(function (t) { return t.length > 1; });
  }
  function count(hay, t) {
    var n = 0, i = hay.indexOf(t);
    while (i !== -1 && n < 20) { n++; i = hay.indexOf(t, i + t.length); }
    return n;
  }
  function search(index, q) {
    var ts = terms(q);
    if (!ts.length) return [];
    var out = [];
    index.forEach(function (p) {
      var title = p.t.toLowerCase(), heads = p.h.join(" ").toLowerCase(), desc = p.d.toLowerCase(), text = p.x.toLowerCase();
      var score = 0, all = true;
      ts.forEach(function (t) {
        var s = (title.indexOf(t) !== -1 ? 12 : 0) + (heads.indexOf(t) !== -1 ? 6 : 0) + (desc.indexOf(t) !== -1 ? 4 : 0) + Math.min(count(text, t), 10);
        if (!s) all = false;
        score += s;
      });
      if (all) out.push({ p: p, score: score });
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out.map(function (r) { return r.p; });
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
  }
  function snippet(p, q) {
    var ts = terms(q), text = p.x, lower = text.toLowerCase(), at = -1;
    for (var i = 0; i < ts.length && at === -1; i++) at = lower.indexOf(ts[i]);
    if (at === -1) return esc(p.d);
    var start = Math.max(0, at - 70), s = (start ? "…" : "") + text.slice(start, at + 150) + "…";
    var html = esc(s);
    ts.forEach(function (t) {
      html = html.replace(new RegExp("(" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig"), "<mark>$1</mark>");
    });
    return html;
  }

  // Suggestions under the search box.
  var pop = document.getElementById("search-pop");
  var active = -1;
  function closePop() { if (pop) { pop.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; } }
  function setActive(i) {
    var links = pop.querySelectorAll("a");
    if (!links.length) return;
    active = (i + links.length) % links.length;
    for (var k = 0; k < links.length; k++) links[k].setAttribute("aria-selected", k === active ? "true" : "false");
    links[active].scrollIntoView({ block: "nearest" });
  }
  if (input && pop) {
    input.addEventListener("focus", loadIndex);
    input.addEventListener("input", function () {
      var q = input.value.trim();
      if (q.length < 2) { closePop(); return; }
      loadIndex().then(function (index) {
        if (input.value.trim() !== q) return;
        var res = search(index, q).slice(0, 8);
        pop.innerHTML = res.length
          ? res.map(function (p) { return '<a role="option" href="' + p.u + '"><strong>' + esc(p.t) + "</strong><span>" + esc(p.s || "Help") + "</span></a>"; }).join("")
          : "<p>No matches. Press Enter to search every page.</p>";
        pop.hidden = false;
        input.setAttribute("aria-expanded", "true");
        active = -1;
      });
    });
    input.addEventListener("keydown", function (e) {
      if (pop.hidden) return;
      if (e.key === "ArrowDown") { e.preventDefault(); setActive(active + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
      else if (e.key === "Escape") { closePop(); }
      else if (e.key === "Enter" && active >= 0) { e.preventDefault(); window.location.href = pop.querySelectorAll("a")[active].getAttribute("href"); }
    });
    document.addEventListener("click", function (e) { if (!e.target.closest || !e.target.closest(".search")) closePop(); });
  }
  // "/" focuses search.
  document.addEventListener("keydown", function (e) {
    if (e.key === "/" && input && document.activeElement && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); }
  });

  // The /search/ page.
  var results = document.getElementById("results");
  if (results) {
    var q = new URLSearchParams(window.location.search).get("q") || "";
    var box = document.getElementById("q2");
    if (box) box.value = q;
    if (q.trim()) {
      loadIndex().then(function (index) {
        var res = search(index, q);
        document.getElementById("all-topics").classList.add("is-hidden");
        results.innerHTML = res.length
          ? "<p>" + res.length + " result" + (res.length === 1 ? "" : "s") + " for <strong>" + esc(q) + "</strong></p><ol>" +
            res.map(function (p) { return '<li><a href="' + p.u + '">' + esc(p.t) + '</a><div class="meta">' + esc(p.s || "Help") + "</div><p>" + snippet(p, q) + "</p></li>"; }).join("") + "</ol>"
          : "<p>Nothing matches <strong>" + esc(q) + "</strong>. Try fewer or different words, or browse the topics in the menu.</p>";
      });
    }
  }
})();
