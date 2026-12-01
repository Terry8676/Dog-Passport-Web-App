// Shared by the website and the server, so the on-screen warning and the notification
// always agree about when a bottle is running low.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Refill = factory();
})(typeof self !== "undefined" ? self : this, function () {
  // How many doses a day a free-text schedule means, or null when we can't tell.
  function dosesPerDay(schedule) {
    const t = String(schedule || "").toLowerCase();
    if (/\b(week|weekly|monthly|other day|prn|as needed)\b/.test(t)) return null;
    if (/\b(four|4)\s*(times|x)\b|\bqid\b/.test(t)) return 4;
    if (/\b(three|3)\s*(times|x)\b|\btid\b|every 8 hours/.test(t)) return 3;
    if (/\b(twice|two times|2 times|2x|bid)\b|morning and (evening|night)|every 12 hours/.test(t)) return 2;
    if (/\b(once|daily|every day|each day|1x|qd|a day|per day|nightly|bedtime|breakfast|dinner|morning|evening|at night)\b/.test(t)) return 1;
    return null;
  }
  
  // Where a medication's bottle stands: doses left, days left (when the schedule says how
  // often), and whether to warn. Warns at 7 days left, or 7 doses when the schedule is unclear.
  function refillInfo(m) {
    if (m.pills_total === null || m.pills_remaining === null) return { tracked: false };
    const dosesLeft = Math.floor(m.pills_remaining / Math.max(1, m.pills_per_dose));
    const perDay = dosesPerDay(m.schedule);
    const days = perDay ? Math.floor(dosesLeft / perDay) : null;
    const out = m.pills_remaining === 0;
    const low = out || (days !== null ? days <= 7 : dosesLeft <= 7);
    const urgent = out || (days !== null ? days <= 3 : dosesLeft <= 3);
    return { tracked: true, dosesLeft, days, low, urgent, out };
  }
  
  function leftText(info) {
    const doses = `${info.dosesLeft} dose${info.dosesLeft === 1 ? "" : "s"}`;
    if (info.days === null) return `About ${doses} left`;
    if (info.days === 0) return `Less than a day left (${doses})`;
    return `About ${info.days} day${info.days === 1 ? "" : "s"} left (${doses})`;
  }

  return { dosesPerDay, refillInfo, leftText };
});
