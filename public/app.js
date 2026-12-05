(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = {
    user: null,
    dogs: [],
    dogId: null,
    mode: "owner",
    modeChosen: false,
    lastDog: { owner: null, sitter: null },
    code: null, // { dogId, code, expires_at } for the invite just created
    renderSeq: 0,
  };

  // ---------- tiny DOM helpers (text only, never innerHTML) ----------

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k.startsWith("on")) n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) n.setAttribute(k, "");
        else n.setAttribute(k, v);
      }
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
    return n;
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    paw: { fill: true, parts: [["circle", { cx: 5.5, cy: 10.5, r: 2 }], ["circle", { cx: 9.2, cy: 6, r: 2 }], ["circle", { cx: 14.8, cy: 6, r: 2 }], ["circle", { cx: 18.5, cy: 10.5, r: 2 }], ["path", { d: "M12 11.2c-2.9 0-5.6 3.1-5.6 5.5 0 1.8 1.4 2.8 3 2.8 1 0 1.7-.4 2.6-.4s1.6.4 2.6.4c1.6 0 3-1 3-2.8 0-2.4-2.7-5.5-5.6-5.5z" }]] },
    check: { parts: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]] },
    mail: { parts: [["rect", { x: 3, y: 5, width: 18, height: 14, rx: 3 }], ["path", { d: "M3.8 7.5l8.2 5.8 8.2-5.8" }]] },
    gear: { parts: [["path", { d: "M4 7h9M17 7h3M4 17h3M11 17h9" }], ["circle", { cx: 15, cy: 7, r: 2 }], ["circle", { cx: 9, cy: 17, r: 2 }]] },
    sun: { parts: [["circle", { cx: 12, cy: 12, r: 4 }], ["path", { d: "M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" }]] },
    moon: { parts: [["path", { d: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" }]] },
    monitor: { parts: [["rect", { x: 3, y: 4, width: 18, height: 12, rx: 2 }], ["path", { d: "M8 20h8M12 16v4" }]] },
    plus: { parts: [["path", { d: "M12 5v14M5 12h14" }]] },
    copy: { parts: [["rect", { x: 9, y: 9, width: 11, height: 11, rx: 2.5 }], ["path", { d: "M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15" }]] },
    alert: { parts: [["path", { d: "M12 4l9 15.5H3z" }], ["path", { d: "M12 10v4.5M12 17.2v.1" }]] },
    edit: { parts: [["path", { d: "M4 20h4L19 9l-4-4L4 16v4z" }], ["path", { d: "M13.5 6.5l4 4" }]] },
    chat: { parts: [["path", { d: "M4 5h16v11H9.5L4 20.5V5z" }]] },
    key: { parts: [["circle", { cx: 8, cy: 14, r: 4 }], ["path", { d: "M11 11l8-8M16 6l3 3" }]] },
  };

  function icon(name, size = 20) {
    const spec = ICONS[name];
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    if (spec.fill) svg.setAttribute("fill", "currentColor");
    else {
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
    }
    for (const [tag, attrs] of spec.parts) {
      const p = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
      svg.append(p);
    }
    return svg;
  }

  document.querySelectorAll("[data-icon]").forEach((n) => n.replaceChildren(icon(n.dataset.icon)));

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "there";
  const initial = (name) => (String(name || "?").trim()[0] || "?").toUpperCase();
  const when = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const STATUS = { given: "Given", skipped: "Skipped", unable: "Couldn't give" };

  function toast(message, kind) {
    const t = h("div", { class: "toast" + (kind === "error" ? " error" : ""), role: kind === "error" ? "alert" : null, text: message });
    $("toasts").append(t);
    setTimeout(() => t.remove(), kind === "error" ? 6000 : 3500);
  }

  // ---------- talking to the server ----------

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.status = status;
      this.data = data || {};
    }
  }

  async function api(url, options) {
    let res;
    try {
      res = await fetch(url, options);
    } catch {
      throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
    }
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const isAuthForm = url === "/api/auth/login" || url === "/api/auth/signup";
      if (res.status === 401 && state.user && !isAuthForm) {
        showAuth({ banner: "Your session ended. Please log in again." });
      } else if (res.status === 403 && data.code === "email_unverified" && state.user) {
        state.user.verified = false;
        showVerify({});
      }
      throw new ApiError(data.error || "Something went wrong. Please try again.", res.status, data);
    }
    return data;
  }

  function send(url, body, method = "POST") {
    return api(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  }

  // ---------- views ----------

  const VIEWS = ["loading-view", "auth-view", "verify-view", "app"];
  function showView(id) {
    VIEWS.forEach((v) => ($(v).hidden = v !== id));
    if (id !== "verify-view") stopCooldown();
    // Light by default until someone is logged in; their saved theme applies inside the app only.
    if (id !== "loading-view" && window.Theme) window.Theme.scope(id === "app");
  }

  // ----- log in / create account -----

  function setTab(which) {
    const login = which === "login";
    $("tab-login").setAttribute("aria-selected", String(login));
    $("tab-login").tabIndex = login ? 0 : -1;
    $("tab-signup").setAttribute("aria-selected", String(!login));
    $("tab-signup").tabIndex = login ? -1 : 0;
    $("login-form").hidden = !login;
    $("signup-form").hidden = login;
    document.querySelectorAll("#auth-view .error").forEach((e) => (e.hidden = true));
  }

  function setBanner(el, text, warn) {
    el.hidden = !text;
    el.textContent = text || "";
    el.classList.toggle("warn", Boolean(warn));
  }

  function showAuth({ banner, warn, tab } = {}) {
    state.user = null;
    state.dogs = [];
    state.dogId = null;
    state.code = null;
    state.modeChosen = false;
    state.lastDog = { owner: null, sitter: null };
    $("login-form").reset();
    $("signup-form").reset();
    $("signup-form").elements.is_owner.checked = true;
    setBanner($("auth-banner"), banner, warn);
    setTab(tab || "login");
    showView("auth-view");
  }

  document.querySelectorAll('[role="tablist"] button[id^="tab-"]').forEach((b) => {
    b.addEventListener("click", () => {
      setTab(b.id === "tab-login" ? "login" : "signup");
      (b.id === "tab-login" ? $("login-email") : $("signup-name")).focus();
    });
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const next = b.id === "tab-login" ? $("tab-signup") : $("tab-login");
      next.click();
      next.focus();
    });
  });

  function formError(form, message) {
    const el = form.querySelector(".error");
    el.textContent = message || "";
    el.hidden = !message;
  }

  async function submitAuth(form, validate, path, payload) {
    formError(form, "");
    setBanner($("auth-banner"), "");
    const problem = validate();
    if (problem) return formError(form, problem);
    const btn = form.querySelector('button[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "One moment…";
    try {
      const user = await send(path, payload());
      onSignedIn(user, { emailSent: user.email_sent, fresh: path.endsWith("signup") });
    } catch (err) {
      formError(form, err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  $("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    submitAuth(
      f,
      () => (!EMAIL_RE.test(f.elements.email.value.trim()) ? "Enter a valid email address." : !f.elements.password.value ? "Enter your password." : ""),
      "/api/auth/login",
      () => ({ email: f.elements.email.value.trim(), password: f.elements.password.value })
    );
  });

  $("signup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    submitAuth(
      f,
      () => {
        if (!f.elements.name.value.trim()) return "Tell us your name so sitters and owners know who you are.";
        if (!EMAIL_RE.test(f.elements.email.value.trim())) return "Enter a valid email address.";
        if (f.elements.password.value.length < 8) return "Your password needs at least 8 characters.";
        if (f.elements.password.value.length > 72) return "Your password can be at most 72 characters.";
        if (!f.elements.is_owner.checked && !f.elements.is_sitter.checked) return "Pick at least one: I own a pet, or I'm a pet sitter.";
        return "";
      },
      "/api/auth/signup",
      () => ({
        name: f.elements.name.value.trim(),
        email: f.elements.email.value.trim(),
        password: f.elements.password.value,
        is_owner: f.elements.is_owner.checked,
        is_sitter: f.elements.is_sitter.checked,
      })
    );
  });

  function onSignedIn(user, opts = {}) {
    state.user = user;
    if (!user.verified) showVerify({ emailSent: opts.emailSent, fresh: opts.fresh });
    else showApp();
  }

  // ----- confirm your email -----

  let cooldownTimer = null;
  let cooldownEnd = 0;

  function stopCooldown() {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }

  function startCooldown(seconds) {
    stopCooldown();
    cooldownEnd = Date.now() + seconds * 1000;
    const btn = $("verify-resend");
    const tick = () => {
      const left = Math.ceil((cooldownEnd - Date.now()) / 1000);
      if (left <= 0) {
        stopCooldown();
        btn.disabled = false;
        btn.textContent = "Send the email again";
      } else {
        btn.disabled = true;
        btn.textContent = `Send again in ${left}s`;
      }
    };
    tick();
    cooldownTimer = setInterval(tick, 500);
  }

  function showVerify({ emailSent, fresh, banner, warn } = {}) {
    $("verify-email").textContent = state.user ? state.user.email : "";
    showView("verify-view");
    const btn = $("verify-resend");
    btn.disabled = false;
    btn.textContent = "Send the email again";
    if (banner) setBanner($("verify-banner"), banner, warn);
    else if (fresh && emailSent) setBanner($("verify-banner"), "Email sent. It can take a minute to arrive.");
    else if (fresh && emailSent === false) setBanner($("verify-banner"), "Your account is ready, but we couldn't send the email. Tap “Send the email again” to retry.", true);
    else setBanner($("verify-banner"), "");
    if (fresh && emailSent) startCooldown(60);
  }

  async function checkVerified({ silent } = {}) {
    try {
      const me = await api("/api/auth/me");
      state.user = me;
      if (me.verified) {
        toast("Email confirmed. Welcome!");
        showApp();
      } else if (!silent) {
        setBanner($("verify-banner"), "Not confirmed yet. Open the link in the email we sent you, then come back here.", true);
      }
    } catch (err) {
      if (!silent && err.status !== 401) setBanner($("verify-banner"), err.message, true);
    }
  }

  $("verify-check").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    await checkVerified();
    b.disabled = false;
  });

  $("verify-resend").addEventListener("click", async () => {
    const btn = $("verify-resend");
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      await send("/api/auth/resend");
      setBanner($("verify-banner"), "A new link is on its way. Older links no longer work.");
      startCooldown(60);
    } catch (err) {
      if (err.data && err.data.retry_after) {
        setBanner($("verify-banner"), "We sent one a moment ago. Check your inbox, or try again shortly.", true);
        startCooldown(err.data.retry_after);
      } else {
        setBanner($("verify-banner"), err.message, true);
        btn.disabled = false;
        btn.textContent = "Send the email again";
      }
    }
  });

  $("verify-logout").addEventListener("click", logout);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (!$("verify-view").hidden) checkVerified({ silent: true });
    else if (!$("app").hidden && !$("dlg").open) renderDog({ silent: true });
  });

  async function logout() {
    await forgetDevice();
    try { await send("/api/auth/logout"); } catch {}
    showAuth({ banner: "You're logged out." });
  }

  // ----- the app -----

  const dogsFor = (mode) => state.dogs.filter((d) => d.role === mode);
  const canOwn = () => state.user.is_owner || dogsFor("owner").length > 0;
  const canSit = () => state.user.is_sitter || dogsFor("sitter").length > 0;

  function showApp() {
    showView("app");
    refreshProfileChip();
    loadDogs();
  }

  function refreshProfileChip() {
    $("profile-name").textContent = state.user.name;
    $("profile-avatar").textContent = initial(state.user.name);
  }

  async function loadDogs() {
    try {
      state.dogs = await api("/api/dogs");
    } catch (err) {
      $("main").replaceChildren(h("p", { class: "error", text: err.message }));
      return;
    }
    const owned = dogsFor("owner").length;
    const sitting = dogsFor("sitter").length;
    const both = canOwn() && canSit();

    if (!both) state.mode = canOwn() ? "owner" : "sitter";
    else if (!state.modeChosen) {
      state.mode = owned || !sitting ? "owner" : "sitter";
      state.modeChosen = true;
    } else if (state.mode === "owner" && !owned && sitting && !state.user.is_owner) state.mode = "sitter";

    selectDogForMode();
    renderSidebar();
    await renderDog();
  }

  function selectDogForMode() {
    const list = dogsFor(state.mode);
    const remembered = list.find((d) => d.id === state.lastDog[state.mode]);
    const current = list.find((d) => d.id === state.dogId);
    const pick = current || remembered || list[0] || null;
    state.dogId = pick ? pick.id : null;
    if (pick) state.lastDog[state.mode] = pick.id;
  }

  function setMode(mode) {
    if (mode === state.mode) return;
    state.mode = mode;
    state.modeChosen = true;
    state.dogId = null;
    selectDogForMode();
    renderSidebar();
    renderDog();
  }

  document.querySelectorAll("#mode-switch button").forEach((b) => {
    b.addEventListener("click", () => setMode(b.dataset.mode));
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const other = document.querySelector(`#mode-switch button:not([data-mode="${b.dataset.mode}"])`);
      other.click();
      other.focus();
    });
  });

  function renderSidebar() {
    const both = canOwn() && canSit();
    $("mode-switch").hidden = !both;
    document.querySelectorAll("#mode-switch button").forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $("mode-label").hidden = both;
    $("mode-label").textContent = state.mode === "owner" ? "My pets" : "Pets I'm sitting for";

    const list = $("dog-list");
    const dogs = dogsFor(state.mode);
    list.replaceChildren();
    if (!dogs.length) {
      list.append(h("p", { class: "side-empty", text: state.mode === "owner" ? "No pets yet. Add your first one below." : "Nothing here yet. Join with a code from an owner." }));
    }
    dogs.forEach((d) => {
      list.append(
        h("button", {
          type: "button",
          class: "dog-item",
          "aria-current": d.id === state.dogId ? "true" : null,
          onClick: () => {
            state.dogId = d.id;
            state.lastDog[state.mode] = d.id;
            renderSidebar();
            renderDog();
          },
        },
          h("span", { class: "avatar tone-" + (d.id % 4), "aria-hidden": "true", text: initial(d.name) }),
          h("span", { class: "text" }, h("span", { class: "dog-name", text: d.name }), h("span", { class: "dog-sub", text: d.role === "owner" ? "Yours" : "Sitting" }))
        )
      );
    });

    const addDogBtn = (cls) => h("button", { type: "button", class: "btn " + cls, onClick: addDog }, icon("plus"), "Add a pet");
    const joinBtn = (cls) => h("button", { type: "button", class: "btn " + cls, onClick: joinWithCode }, icon("key"), "Join with a code");
    const actions = $("side-actions");
    actions.replaceChildren();
    if (state.mode === "owner") {
      actions.append(addDogBtn("btn-soft"));
      if (!both) actions.append(joinBtn("btn-ghost"));
    } else {
      actions.append(joinBtn("btn-soft"));
      if (!both) actions.append(addDogBtn("btn-ghost"));
    }
  }

  const { refillInfo, leftText } = window.Refill;

  function steps(items) {
    return h("ol", { class: "steps" }, ...items.map((t) => h("li", {}, h("span", { text: t }))));
  }

  function emptyState() {
    const owner = state.mode === "owner";
    const box = h("div", { class: "card empty" });
    box.append(h("div", { class: "empty-art" }, icon("paw", 30)));
    if (owner) {
      box.append(
        h("h1", { text: `Welcome, ${firstName(state.user.name)}` }),
        h("p", { text: "Here's how it works. It takes about a minute to set up." }),
        steps(["Add your pet", "Add each medication and how many pills are in the bottle", "Invite a sitter with a one-time code so they can log doses too"]),
        h("div", { class: "row" }, h("button", { type: "button", class: "btn btn-primary", onClick: addDog }, icon("plus"), "Add your first pet"))
      );
    } else {
      box.append(
        h("h1", { text: "No pets to look after yet" }),
        h("p", { text: "Here's how it works." }),
        steps(["Ask the pet's owner for a one-time invite code", "Enter it with “Join with a code”", "You'll see the medications and can log every dose. The owner sees it right away"]),
        h("div", { class: "row" }, h("button", { type: "button", class: "btn btn-primary", onClick: joinWithCode }, icon("key"), "Join with a code"))
      );
    }
    return box;
  }

  async function renderDog({ silent } = {}) {
    const main = $("main");
    const dog = state.dogs.find((d) => d.id === state.dogId);
    const seq = ++state.renderSeq;
    if (!dog) {
      main.replaceChildren(emptyState());
      return;
    }
    const id = dog.id;
    const owner = dog.role === "owner";

    let meds, team, logs;
    try {
      [meds, team] = await Promise.all([api(`/api/dogs/${id}/meds`), api(`/api/dogs/${id}/members`)]);
      logs = await Promise.all(meds.map((m) => api(`/api/meds/${m.id}/logs`).catch(() => [])));
    } catch (err) {
      if (seq !== state.renderSeq) return;
      if (!silent) {
        if (err.status === 404) {
          // The dog is gone, or access was removed while this page was open.
          await loadDogs();
          return;
        }
        main.replaceChildren(h("p", { class: "error", text: err.message }));
      }
      return;
    }
    if (seq !== state.renderSeq) return; // switched dogs (or reloaded) while loading

    const parts = [];

    const actions = h("div", { class: "head-actions" });
    if (owner) {
      actions.append(
        h("button", { type: "button", class: "btn btn-primary", onClick: () => addMedication(id) }, icon("plus"), "Add medication"),
        h("button", { type: "button", class: "btn btn-ghost", onClick: () => createInvite(id) }, icon("key"), "Invite a sitter"),
        h("button", { type: "button", class: "btn btn-ghost", onClick: () => editPet(dog) }, icon("edit"), "Edit pet")
      );
    }
    parts.push(
      h("header", { class: "page-head" },
        h("div", {},
          h("div", { class: "title-row" }, h("h1", { text: dog.name }), h("span", { class: "chip" + (owner ? "" : " sitter"), text: owner ? "Your pet" : "Sitting" })),
          h("p", { class: "page-sub", text: owner ? "Medications, pill counts and your care team." : "Log each dose as you give it. The owner sees it right away." })
        ),
        actions
      )
    );

    if (!owner) {
      parts.push(h("div", { class: "notice", text: `You're a sitter for ${dog.name}. You can see everything and log doses. Only the owner can add medications, change pill counts, or invite and remove people.` }));
    }

    const lowMeds = meds.filter((m) => refillInfo(m).low);
    if (lowMeds.length) {
      const names = lowMeds.map((m) => m.name).join(", ");
      const out = lowMeds.some((m) => refillInfo(m).out);
      parts.push(
        h("div", { class: "notice warn", role: "status" }, icon("alert", 18),
          h("span", { text: `${names} ${lowMeds.length === 1 ? "is" : "are"} ${out ? "low or out" : "running low"}. ${owner ? "Time to refill and start a new bottle." : `Let ${dog.name}'s owner know.`}` })
        )
      );
    }

    if (owner && state.code && state.code.dogId === id) {
      const exp = new Date(state.code.expires_at).toLocaleDateString([], { month: "long", day: "numeric" });
      parts.push(
        h("div", { class: "card invite-card" },
          h("p", { text: `Give this code to your sitter. It works once and expires on ${exp}.` }),
          h("div", { class: "invite-row" },
            h("span", { class: "invite-code", text: state.code.code }),
            h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => copyText(state.code.code) }, icon("copy", 16), "Copy")
          )
        )
      );
    }

    const medsCol = h("section", { class: "meds", "aria-label": "Medications" });
    if (!meds.length) {
      medsCol.append(
        h("div", { class: "card empty" },
          h("h2", { text: "No medications yet" }),
          h("p", { text: owner ? "Add the first medication to start tracking doses and pills." : "The owner hasn't added any medications yet." }),
          owner ? h("div", { class: "row" }, h("button", { type: "button", class: "btn btn-primary", onClick: () => addMedication(id) }, icon("plus"), "Add medication")) : null
        )
      );
    }
    meds.forEach((m, i) => medsCol.append(medCard(m, logs[i], owner)));

    const aside = h("aside", { class: "card team", "aria-label": "Care team" });
    aside.append(h("h2", { text: "Care team" }), h("p", { class: "page-sub", text: owner ? "People who can see and log doses for " + dog.name + "." : "Everyone looking after " + dog.name + "." }));
    team.forEach((p) => {
      const who = h("div", { class: "who" }, h("span", { text: p.name + (p.id === state.user.id ? " (you)" : "") }), h("small", { text: cap(p.role) }), p.email ? h("small", { text: p.email }) : null);
      const row = h("div", { class: "person" }, h("span", { class: "avatar sm tone-" + (p.id % 4), "aria-hidden": "true", text: initial(p.name) }), who);
      if (owner && p.role === "sitter") {
        row.append(h("button", { type: "button", class: "btn btn-danger btn-sm", onClick: () => removeSitter(dog, p) }, "Remove"));
      }
      aside.append(row);
    });
    if (owner && team.length === 1) {
      aside.append(h("p", { class: "hint", text: "No sitters yet. Use “Invite a sitter” to make a one-time code." }));
    }
    if (!owner) {
      aside.append(h("button", { type: "button", class: "btn btn-danger btn-sm leave", onClick: () => leaveDog(dog) }, "Stop sitting for this pet"));
    }

    parts.push(h("div", { class: "layout" }, medsCol, aside));
    main.replaceChildren(...parts);
  }

  function medCard(m, logs, owner) {
    const card = h("article", { class: "card med" });
    const top = h("div", { class: "med-top" },
      h("div", {}, h("h2", { text: m.name }), h("p", { class: "med-meta", text: [m.dose, m.schedule].filter(Boolean).join(" · ") || "No dose details" }))
    );
    if (owner) {
      top.append(
        h("div", { class: "med-tools" },
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => editMedication(m) }, "Edit"),
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => newBottle(m) }, "New bottle")
        )
      );
    }
    card.append(top);

    const info = refillInfo(m);
    if (info.tracked) {
      const fill = h("div");
      fill.style.width = (m.pills_total > 0 ? Math.round((m.pills_remaining / m.pills_total) * 100) : 0) + "%";
      card.append(
        h("div", { class: "pill-line" },
          h("strong", { text: `${m.pills_remaining} of ${m.pills_total} pills left` }),
          h("span", { text: info.out ? "None left" : leftText(info) })
        ),
        h("div", { class: "bar" + (info.low ? " low" : ""), role: "img", "aria-label": `${m.pills_remaining} of ${m.pills_total} pills left` }, fill)
      );
      if (info.out) card.append(h("p", { class: "low-note urgent" }, icon("alert", 18), "Out of pills. Time to refill."));
      else if (info.low) card.append(h("p", { class: "low-note" + (info.urgent ? " urgent" : "") }, icon("alert", 18), info.urgent ? "Almost out. Refill very soon." : "Running low. Time to refill soon."));
    } else {
      card.append(h("p", { class: "med-meta", text: "Pill count isn't tracked for this medication." }));
    }

    const noteId = "note-" + m.id;
    const noteInput = h("input", { id: noteId, class: "note-input", type: "text", maxlength: "200", autocomplete: "off", placeholder: "Add a note (optional), like “with food”" });
    card.append(h("div", { class: "note-field" }, h("label", { class: "sr", for: noteId, text: `Note for ${m.name} (optional)` }), noteInput));

    const actions = h("div", { class: "actions" });
    ["given", "skipped", "unable"].forEach((s) => {
      actions.append(
        h("button", {
          type: "button",
          class: "btn btn-" + s,
          onClick: async () => {
            const buttons = actions.querySelectorAll("button");
            buttons.forEach((x) => (x.disabled = true));
            try {
              await send(`/api/meds/${m.id}/logs`, { status: s, note: noteInput.value.trim() });
              toast(`${m.name}: ${STATUS[s].toLowerCase()} logged`);
              await renderDog();
            } catch (err) {
              toast(err.message, "error");
              buttons.forEach((x) => (x.disabled = false));
            }
          },
          text: STATUS[s],
        })
      );
    });
    card.append(actions);

    const history = h("div", { class: "history" });
    history.append(h("p", { class: "history-title", text: "Recent" }));
    if (!logs.length) history.append(h("p", { class: "med-meta", text: "No doses logged yet." }));
    else {
      const ul = h("ul");
      logs.slice(0, 4).forEach((l) =>
        ul.append(
          h("li", {},
            h("span", { class: "dot " + l.status, "aria-hidden": "true" }),
            h("span", { class: "what", text: STATUS[l.status] || cap(l.status) }),
            h("span", { text: `${when(l.logged_at)} · ${l.logged_by_name || "a former member"}` }),
            l.can_undo ? h("button", { type: "button", class: "btn btn-ghost btn-sm undo", onClick: () => undoEntry(m, l) }, "Undo") : null,
            l.note ? h("span", { class: "log-note", text: l.note }) : null
          )
        )
      );
      history.append(ul);
    }
    card.append(history);
    return card;
  }

  // ----- dialogs -----

  const dlg = $("dlg");
  const dlgForm = $("dlg-form");
  $("dlg-cancel").addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  // A reusable popup. Throw inside onSubmit to show an error in the popup.
  function openForm({ title, text, fields = [], build, submit = "Save", cancel = "Cancel", danger, onSubmit }) {
    $("dlg-title").textContent = title;
    $("dlg-text").textContent = text || "";
    $("dlg-text").hidden = !text;
    const box = $("dlg-fields");
    box.replaceChildren();
    fields.forEach((f, i) => {
      const id = "dlg-f-" + i;
      const input = f.type === "textarea"
        ? h("textarea", { id, name: f.name, rows: f.rows || 5, placeholder: f.placeholder, required: f.required, maxlength: f.maxlength })
        : h("input", { id, name: f.name, type: f.type || "text", placeholder: f.placeholder, required: f.required, min: f.min, max: f.max, maxlength: f.maxlength, autocomplete: f.autocomplete || "off", inputmode: f.inputmode, value: f.value });
      if (f.type === "textarea" && f.value) input.value = f.value;
      box.append(h("div", { class: "field" }, h("label", { for: id, text: f.label }), input));
    });
    if (build) build(box);
    const ok = $("dlg-ok");
    ok.textContent = submit;
    ok.className = "btn " + (danger ? "btn-danger" : "btn-primary");
    ok.disabled = false;
    $("dlg-cancel").textContent = cancel;
    $("dlg-error").hidden = true;
    dlgForm.onsubmit = async (e) => {
      e.preventDefault();
      if (!dlgForm.reportValidity()) return;
      ok.disabled = true;
      try {
        await onSubmit(Object.fromEntries(new FormData(dlgForm)), dlgForm);
        dlg.close();
      } catch (err) {
        $("dlg-error").textContent = err.message;
        $("dlg-error").hidden = false;
      } finally {
        ok.disabled = false;
      }
    };
    if (!dlg.open) dlg.showModal();
    const first = box.querySelector("input, textarea");
    if (first && first.type !== "checkbox" && first.type !== "radio") first.focus();
  }

  function confirmAction({ title, text, label, onConfirm }) {
    openForm({ title, text, submit: label, danger: true, onSubmit: onConfirm });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Code copied");
    } catch {
      toast("Couldn't copy automatically. Select the code and copy it.", "error");
    }
  }

  function addDog() {
    openForm({
      title: "Add a pet",
      fields: [{ name: "name", label: "Pet's name", required: true, maxlength: 60 }],
      submit: "Add pet",
      onSubmit: async (v) => {
        const dog = await send("/api/dogs", { name: v.name.trim() });
        state.user.is_owner = true;
        state.mode = "owner";
        state.modeChosen = true;
        state.dogId = dog.id;
        state.lastDog.owner = dog.id;
        await loadDogs();
        toast(`${dog.name} added`);
      },
    });
  }

  function joinWithCode() {
    openForm({
      title: "Join with a code",
      text: "Enter the one-time code the owner gave you.",
      fields: [{ name: "code", label: "Invite code", required: true, maxlength: 20, placeholder: "e.g. 3F9A1C0B7D" }],
      submit: "Join",
      onSubmit: async (v) => {
        const dog = await send("/api/invites/redeem", { code: v.code });
        state.user.is_sitter = true;
        state.mode = "sitter";
        state.modeChosen = true;
        state.dogId = dog.id;
        state.lastDog.sitter = dog.id;
        await loadDogs();
        toast(`You're now sitting for ${dog.name}`);
      },
    });
  }

  function addMedication(dogId) {
    openForm({
      title: "Add a medication",
      fields: [
        { name: "name", label: "Medication", required: true, maxlength: 100 },
        { name: "dose", label: "Dose", placeholder: "e.g. 1 tablet", maxlength: 100 },
        { name: "schedule", label: "Schedule", placeholder: "e.g. 8am daily", maxlength: 100 },
        { name: "pills_total", label: "Pills in the bottle (optional)", type: "number", min: "0", max: "10000", inputmode: "numeric" },
        { name: "pills_per_dose", label: "Pills per dose", type: "number", min: "1", max: "100", placeholder: "1", inputmode: "numeric" },
      ],
      submit: "Add medication",
      onSubmit: async (v) => {
        await send(`/api/dogs/${dogId}/meds`, v);
        await renderDog();
        toast("Medication added");
      },
    });
  }

  function newBottle(m) {
    openForm({
      title: `New bottle of ${m.name}`,
      fields: [{ name: "pills", label: "Pills in the new bottle", type: "number", min: "1", max: "10000", required: true, inputmode: "numeric" }],
      submit: "Save",
      onSubmit: async (v) => {
        await send(`/api/meds/${m.id}/refill`, { pills: v.pills });
        await renderDog();
        toast("Pill count updated");
      },
    });
  }

  async function createInvite(dogId) {
    try {
      state.code = { dogId, ...(await send(`/api/dogs/${dogId}/invites`)) };
      await renderDog();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function removeSitter(dog, person) {
    confirmAction({
      title: `Remove ${person.name}?`,
      text: `${person.name} will no longer see ${dog.name}'s medications. Their past entries stay in the history.`,
      label: "Remove",
      onConfirm: async () => {
        await send(`/api/dogs/${dog.id}/members/${person.id}`, {}, "DELETE");
        await renderDog();
        toast(`${person.name} removed`);
      },
    });
  }

  function leaveDog(dog) {
    confirmAction({
      title: `Stop sitting for ${dog.name}?`,
      text: "You'll need a new invite code from the owner to rejoin.",
      label: "Stop sitting",
      onConfirm: async () => {
        await send(`/api/dogs/${dog.id}/members/${state.user.id}`, {}, "DELETE");
        state.dogId = null;
        await loadDogs();
        toast(`You're no longer sitting for ${dog.name}`);
      },
    });
  }

  function editPet(dog) {
    openForm({
      title: "Edit pet",
      fields: [{ name: "name", label: "Pet's name", required: true, maxlength: 60, value: dog.name }],
      submit: "Save changes",
      build(box) {
        box.append(
          h("hr", { class: "dlg-divider" }),
          h("p", { class: "hint", text: "Deleting a pet also removes its medications, history and care team access. This can't be undone." }),
          h("button", { type: "button", class: "btn btn-danger btn-sm danger-btn", onClick: () => deletePet(dog) }, "Delete this pet…")
        );
      },
      onSubmit: async (v) => {
        await send(`/api/dogs/${dog.id}`, { name: v.name.trim() }, "PATCH");
        await loadDogs();
        toast("Saved");
      },
    });
  }

  function deletePet(dog) {
    openForm({
      title: `Delete ${dog.name}?`,
      text: `This permanently deletes ${dog.name}, every medication and dose entry, and everyone's access. It can't be undone.`,
      fields: [{ name: "confirm", label: `Type “${dog.name}” to confirm`, required: true, maxlength: 60 }],
      submit: "Delete pet",
      danger: true,
      onSubmit: async (v) => {
        if (v.confirm.trim().toLowerCase() !== dog.name.trim().toLowerCase()) throw new Error("That doesn't match the pet's name.");
        await send(`/api/dogs/${dog.id}`, {}, "DELETE");
        if (state.code && state.code.dogId === dog.id) state.code = null;
        state.dogId = null;
        state.lastDog[state.mode] = null;
        await loadDogs();
        toast(`${dog.name} was deleted`);
      },
    });
  }

  function editMedication(m) {
    openForm({
      title: `Edit ${m.name}`,
      fields: [
        { name: "name", label: "Medication", required: true, maxlength: 100, value: m.name },
        { name: "dose", label: "Dose", maxlength: 100, value: m.dose || "" },
        { name: "schedule", label: "Schedule", maxlength: 100, value: m.schedule || "" },
        { name: "pills_per_dose", label: "Pills per dose", type: "number", min: "1", max: "100", inputmode: "numeric", value: String(m.pills_per_dose) },
      ],
      submit: "Save changes",
      build(box) {
        box.append(
          h("p", { class: "hint", text: "To change how many pills are left, use “New bottle”." }),
          h("hr", { class: "dlg-divider" }),
          h("button", { type: "button", class: "btn btn-danger btn-sm danger-btn", onClick: () => deleteMedication(m) }, "Delete this medication…")
        );
      },
      onSubmit: async (v) => {
        await send(`/api/meds/${m.id}`, v, "PATCH");
        await renderDog();
        toast("Saved");
      },
    });
  }

  function deleteMedication(m) {
    confirmAction({
      title: `Delete ${m.name}?`,
      text: "This removes the medication and all of its history. It can't be undone.",
      label: "Delete medication",
      onConfirm: async () => {
        await send(`/api/meds/${m.id}`, {}, "DELETE");
        await renderDog();
        toast(`${m.name} was deleted`);
      },
    });
  }

  async function undoEntry(m, entry) {
    try {
      await send(`/api/meds/${m.id}/logs/${entry.id}`, {}, "DELETE");
      toast("Entry undone");
    } catch (err) {
      toast(err.message, "error");
    }
    await renderDog();
  }

  let feedbackFormUrl = null; // set from /api/auth/config when the site has a survey link

  function openFeedback() {
    openForm({
      title: "Send feedback",
      text: "Tell us what works, what's confusing, or what you wish it did. Please don't include private details.",
      fields: [{ name: "message", label: "Your feedback", type: "textarea", required: true, maxlength: 2000, rows: 5 }],
      submit: "Send feedback",
      build(box) {
        const kinds = [["idea", "An idea"], ["bug", "Something's broken"], ["praise", "Something I like"], ["other", "Other"]];
        if (feedbackFormUrl) {
          box.append(
            h("p", { class: "hint survey-link" }, "Prefer to answer a few questions? ",
              h("a", { href: feedbackFormUrl, target: "_blank", rel: "noopener noreferrer", text: "Take the 2-minute survey" }))
          );
        }
        box.prepend(
          h("fieldset", { class: "field" },
            h("legend", {}, "What kind of feedback?"),
            h("div", { class: "theme-options kind-options" },
              ...kinds.map(([val, label]) =>
                h("label", { class: "theme-opt" }, h("input", { type: "radio", name: "kind", value: val, checked: val === "idea" }), h("span", {}, label))
              )
            )
          )
        );
      },
      onSubmit: async (v) => {
        await send("/api/feedback", { kind: v.kind || "other", message: v.message });
        toast("Thank you! Your feedback was sent.");
      },
    });
  }

  // ----- settings -----

  // ---------- notifications on this device ----------

  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  function keyBytes(base64Url) {
    const pad = "=".repeat((4 - (base64Url.length % 4)) % 4);
    const raw = atob((base64Url + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  // This device's browser subscription, if any (does not ask for permission).
  async function deviceSubscription() {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  // Called when logging out, so the next person on a shared device doesn't get this person's alerts.
  async function forgetDevice() {
    try {
      if (!pushSupported()) return;
      const sub = await deviceSubscription();
      if (sub) await send("/api/push/unsubscribe", { endpoint: sub.endpoint });
    } catch {}
  }

  function notificationsSection() {
    const box = h("fieldset", { class: "field notify-field", hidden: true }, h("legend", {}, "Notifications on this device"));
    const msg = h("p", { class: "hint" });
    const buttons = h("div", { class: "row-btns" });
    // Result of the last button press. Kept apart from `msg` so redrawing the section doesn't wipe it.
    const result = h("p", { class: "hint result", role: "status" });
    box.append(msg, buttons, result);

    const btn = (label, onClick, ghost = true) =>
      h("button", { type: "button", class: "btn btn-sm " + (ghost ? "btn-ghost" : "btn-primary"), onClick: async (e) => {
        e.currentTarget.disabled = true;
        result.textContent = "";
        try { await onClick(); } catch (err) { result.textContent = err.message || "Something went wrong."; }
        render();
      } }, label);

    async function turnOn(cfg) {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Notifications weren't allowed. You can change this in your browser's site settings.");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      const subscribe = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.public_key) });
      try {
        sub = sub || (await subscribe());
      } catch {
        if (sub) await sub.unsubscribe();
        sub = await subscribe();
      }
      await send("/api/push/subscribe", { subscription: sub.toJSON() });
      toast("Notifications are on");
    }

    async function turnOff() {
      const sub = await deviceSubscription();
      if (sub) {
        await send("/api/push/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      toast("Notifications are off");
    }

    async function render() {
      buttons.replaceChildren();
      let cfg;
      try { cfg = await api("/api/push/config"); } catch { return; }
      if (!cfg.enabled) return; // not set up on this server: show nothing
      box.hidden = false;
      if (!pushSupported()) {
        msg.textContent = isIOS()
          ? "On an iPhone or iPad, first tap Share, then Add to Home Screen, and open Pet Care Passport from your Home Screen. Then you can turn notifications on here."
          : "This browser can't show notifications from websites.";
        return;
      }
      if (Notification.permission === "denied") {
        msg.textContent = "Notifications are blocked for this site. Allow them in your browser's site settings, then come back here.";
        return;
      }
      let on = false;
      try {
        const sub = await deviceSubscription();
        on = sub ? (await send("/api/push/status", { endpoint: sub.endpoint })).subscribed : false;
      } catch {}
      if (on) {
        msg.textContent = "On. You'll get a notification when someone else logs a dose for a pet you share, or when a bottle is running low.";
        buttons.append(
          btn("Send me a test", async () => {
            const r = await send("/api/push/test", {});
            result.textContent = r.sent
              ? "Test sent. It should appear in a moment. If it doesn't, check that notifications are allowed for your browser in your computer or phone settings, and that Do Not Disturb is off."
              : "Nothing was sent. Try turning notifications off and on again.";
          }),
          btn("Turn off", turnOff)
        );
      } else {
        msg.textContent = "Get a notification when someone else logs a dose for a pet you share, or when a bottle is running low.";
        buttons.append(btn("Turn on notifications", () => turnOn(cfg), false));
      }
    }

    render();
    return box;
  }

  function changePassword() {
    openForm({
      title: "Change password",
      submit: "Change password",
      fields: [
        { name: "current", label: "Current password", type: "password", required: true, maxlength: 200, autocomplete: "current-password" },
        { name: "next", label: "New password (at least 8 characters)", type: "password", required: true, maxlength: 72, autocomplete: "new-password" },
        { name: "again", label: "New password again", type: "password", required: true, maxlength: 72, autocomplete: "new-password" },
      ],
      onSubmit: async (v) => {
        if (v.next.length < 8) throw new Error("The new password must be at least 8 characters.");
        if (v.next !== v.again) throw new Error("The two new passwords don't match.");
        await send("/api/auth/password", { current: v.current, next: v.next }, "PATCH");
        toast("Password changed");
      },
    });
  }

  function openProfile() {
    const u = state.user;
    openForm({
      title: "Settings",
      submit: "Save changes",
      fields: [{ name: "name", label: "Your name", required: true, maxlength: 40, value: u.name, autocomplete: "name" }],
      build(box) {
        const roleChip = (name, title, sub, checked) =>
          h("label", { class: "role-chip" }, h("input", { type: "checkbox", name, checked }), h("span", {}, h("strong", { text: title }), h("small", { text: sub })));
        box.append(
          h("fieldset", { class: "field role-field" },
            h("legend", {}, "How you use the app"),
            h("div", { class: "role-options" },
              roleChip("is_owner", "I own a pet", "Track medication and invite sitters", u.is_owner),
              roleChip("is_sitter", "I'm a pet sitter", "Care for pets you're invited to", u.is_sitter)
            ),
            h("p", { class: "hint", text: "Pick one or both. Access to a specific pet always comes from owning it or being invited." })
          ),
          h("fieldset", { class: "field" },
            h("legend", {}, "Appearance on this device"),
            h("div", { class: "theme-options" },
              ...[["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "Match my device", "monitor"]].map(([val, label, ic]) =>
                h("label", { class: "theme-opt" },
                  h("input", { type: "radio", name: "theme", value: val, checked: window.Theme.get() === val, onChange: () => window.Theme.set(val) }),
                  h("span", {}, icon(ic), label)
                )
              )
            )
          ),
          notificationsSection(),
          h("div", { class: "dlg-section" }, h("span", { class: "label", text: "Email" }), h("p", { class: "readonly", text: u.email })),
          h("hr", { class: "dlg-divider" }),
          h("div", { class: "row-btns" },
            h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: openFeedback }, icon("chat", 16), "Send feedback"),
            h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: changePassword }, icon("key", 16), "Change password"),
            h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => { dlg.close(); logout(); } }, "Log out")
          )
        );
      },
      onSubmit: async (v, form) => {
        const isOwner = form.elements.is_owner.checked;
        const isSitter = form.elements.is_sitter.checked;
        if (!isOwner && !isSitter) throw new Error("Keep at least one role selected.");
        const me = await send("/api/auth/me", { name: v.name.trim(), is_owner: isOwner, is_sitter: isSitter }, "PATCH");
        state.user = me;
        refreshProfileChip();
        await loadDogs();
        toast("Settings saved");
      },
    });
  }

  $("profile-btn").addEventListener("click", openProfile);
  $("feedback-btn").addEventListener("click", openFeedback);
  $("feedback-btn-mobile").addEventListener("click", openFeedback);
  $("settings-btn").addEventListener("click", openProfile);

  // ---------- start ----------

  async function init() {
    try {
      const cfg = await api("/api/auth/config");
      $("signup-fine").hidden = cfg.verification_required === false;
      feedbackFormUrl = cfg.feedback_form_url || null;
    } catch {}
    const params = new URLSearchParams(location.search);
    const token = params.get("verify");
    let outcome = null; // "ok" | "bad" | null
    if (token) {
      history.replaceState(null, "", location.pathname); // keep the token out of the address bar and history
      try {
        await send("/api/auth/verify", { token });
        outcome = "ok";
      } catch {
        outcome = "bad";
      }
    }

    let me = null;
    try { me = await api("/api/auth/me"); } catch {}

    if (!me) {
      if (outcome === "ok") showAuth({ banner: "Email confirmed. Log in to get started." });
      else if (outcome === "bad") showAuth({ banner: "That confirmation link is invalid or has expired. Log in and we'll send you a new one.", warn: true });
      else showAuth();
      return;
    }
    state.user = me;
    if (me.verified) {
      showApp();
      if (outcome === "ok") toast("Email confirmed. Welcome!");
    } else {
      showVerify(outcome === "bad" ? { banner: "That link is invalid or has expired. We can send you a new one.", warn: true } : {});
    }
  }

  init();
})();
