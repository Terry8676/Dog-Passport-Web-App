const path = require("path");
const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const { isProd } = require("./config");
const { requireVerified, requireUser } = require("./auth");
const { limits, sameOrigin } = require("./security");

const app = express();

// Render sits in front of the app. Trust exactly one proxy hop so req.ip (used by
// the rate limiters) is the visitor's address, not the proxy's.
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        // Safari refuses plain-http localhost when this is set, so only use it in production.
        upgradeInsecureRequests: isProd() ? [] : null,
      },
    },
  })
);

// Render's health check: before the rate limiter so it is never throttled.
app.get("/api/health", (req, res) => res.json({ status: "ok" }));

// Never let a browser or proxy keep a copy of account or medication data.
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());
app.use("/api", sameOrigin, limits.api);

app.use(express.static(path.join(__dirname, "..", "public")));

app.use("/api/auth", require("./routes/auth"));
app.use("/api/dogs", requireVerified, require("./routes/dogs"));
app.use("/api/meds", requireVerified, require("./routes/meds"));
app.use("/api/feedback", limits.feedback, requireUser, require("./routes/feedback"));
app.use("/api/push", limits.push, requireUser, require("./routes/push"));
app.use("/api/invites", limits.redeem, requireVerified, require("./routes/invites"));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});

module.exports = app;
