const { describe, it, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { setupApp, agent } = require("./helpers/setup");

let ctx;
before(async () => { ctx = await setupApp(); });
after(() => ctx.close());
afterEach(() => { delete process.env.FEEDBACK_FORM_URL; });

const config = async () => (await agent(ctx.base).get("/api/auth/config")).body;

describe("feedback survey link", () => {
  it("is left out unless the site owner sets one", async () => {
    assert.equal("feedback_form_url" in (await config()), false);
  });

  it("is passed on when it is a normal https link", async () => {
    process.env.FEEDBACK_FORM_URL = "https://docs.google.com/forms/d/e/abc123/viewform";
    assert.equal((await config()).feedback_form_url, "https://docs.google.com/forms/d/e/abc123/viewform");
    process.env.FEEDBACK_FORM_URL = "  https://forms.gle/AbC123  ";
    assert.equal((await config()).feedback_form_url, "https://forms.gle/AbC123");
  });

  it("refuses anything that isn't a plain https link", async () => {
    for (const bad of ["http://forms.gle/x", "javascript:alert(1)", "https://x.example.com/a b", 'https://x.example.com/"onmouseover="x', "data:text/html,hi", "https://x.example.com/" + "a".repeat(600), ""]) {
      process.env.FEEDBACK_FORM_URL = bad;
      assert.equal("feedback_form_url" in (await config()), false, bad.slice(0, 40));
    }
  });
});
