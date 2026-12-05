// The saved colour theme must only apply inside the app: the login screen is always light.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const code = fs.readFileSync(path.join(__dirname, "..", "public", "theme.js"), "utf8");

function load({ saved = {}, deviceDark = false } = {}) {
  const store = { ...saved };
  const attrs = {};
  const window = {
    matchMedia: () => ({ matches: deviceDark, addEventListener() {} }),
  };
  const sandbox = {
    window,
    document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => (store[k] = String(v)),
    },
  };
  vm.runInNewContext(code, sandbox);
  return { Theme: window.Theme, attrs, store };
}

test("first-time visitors get light mode, even on a dark device", () => {
  const { attrs } = load({ deviceDark: true });
  assert.equal(attrs["data-theme"], "light");
});

test("a saved Dark choice does not apply on the logged-out screens", () => {
  const { attrs, Theme } = load({ saved: { "dcp-theme": "dark", "dcp-theme-scope": "public" } });
  assert.equal(attrs["data-theme"], "light");
  Theme.scope(false);
  assert.equal(attrs["data-theme"], "light");
});

test("'Match my device' stays light on the login screen of a dark device", () => {
  const { attrs } = load({ saved: { "dcp-theme": "system" }, deviceDark: true });
  assert.equal(attrs["data-theme"], "light");
});

test("the saved choice applies inside the app and is kept after leaving it", () => {
  const { attrs, Theme, store } = load({ saved: { "dcp-theme": "dark" } });
  Theme.scope(true);
  assert.equal(attrs["data-theme"], "dark");
  Theme.scope(false);
  assert.equal(attrs["data-theme"], "light");
  assert.equal(store["dcp-theme"], "dark");
  Theme.scope(true);
  assert.equal(attrs["data-theme"], "dark");
});

test("a returning logged-in visitor gets their theme on first paint", () => {
  const { attrs } = load({ saved: { "dcp-theme": "dark", "dcp-theme-scope": "app" } });
  assert.equal(attrs["data-theme"], "dark");
});
