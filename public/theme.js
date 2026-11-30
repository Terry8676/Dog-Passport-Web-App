// Applies the saved colour theme before the page paints (so there is no flash).
// Kept as its own file because the site's security policy forbids inline scripts.
(function () {
  var KEY = "dcp-theme";
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function read() {
    try {
      var v = localStorage.getItem(KEY);
      if (v === "light" || v === "dark" || v === "system") return v;
    } catch (e) {}
    return "light"; // light is the default
  }

  function apply(pref) {
    var dark = pref === "dark" || (pref === "system" && media && media.matches);
    root.setAttribute("data-theme", dark ? "dark" : "light");
  }

  var current = read();
  apply(current);

  if (media) {
    var onChange = function () { if (current === "system") apply("system"); };
    if (media.addEventListener) media.addEventListener("change", onChange);
    else if (media.addListener) media.addListener(onChange);
  }

  window.Theme = {
    get: function () { return current; },
    set: function (pref) {
      current = pref === "dark" || pref === "system" ? pref : "light";
      try { localStorage.setItem(KEY, current); } catch (e) {}
      apply(current);
    },
  };
})();
