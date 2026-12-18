// How it works: interactive channel, tamper demo, and still diagram for reduced motion.
const root = window.__tallyRoutes && window.__tallyRoutes["/how-it-works"];
const $ = (id) => root.querySelector("#" + id);

if (matchMedia("(prefers-reduced-motion: reduce)").matches) root.querySelectorAll(".dg animateMotion").forEach((a) => a.parentNode.remove());

// ----- channel -----
const START = { team: 500, con: 100 };
let ch, closed, n, sum, lines;
function reset() {
  ch = { ...START }; closed = false; n = 0; sum = 0; lines = [];
  draw("Channel open · 600 CKB total");
  $("chan-log").innerHTML = "<span>Press a button to merge a pull request and watch the balance move.</span>";
}
function draw(stateText) {
  $("seg-team").style.flexGrow = Math.max(ch.team, 0.0001);
  $("seg-con").style.flexGrow = Math.max(ch.con, 0.0001);
  $("seg-team").textContent = ch.team ? `Team ${ch.team}` : "";
  $("seg-con").textContent = `You ${ch.con}`;
  $("chan-state").textContent = stateText;
  $("c-n").textContent = n;
  $("c-sum").textContent = sum;
  $("c-tx").textContent = closed ? 2 : 1;
  $("c-tx-sub").textContent = closed ? "open and close, nothing between" : "just the opening one";
  for (const b of root.querySelectorAll("[data-pay]")) b.disabled = closed || ch.team < Number(b.dataset.pay);
  root.querySelector('[data-act="close"]').disabled = closed;
}
function say(line) {
  lines.unshift(line);
  $("chan-log").innerHTML = lines.slice(0, 4).map((l) => `<span>${l}</span>`).join("");
}
$("chan").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.pay) {
    const amt = Number(b.dataset.pay);
    if (closed || ch.team < amt) return;
    const ms = 280 + Math.round(Math.random() * 120);
    ch.team -= amt; ch.con += amt; n++; sum += amt;
    say(`PR #${100 + n} merged, rules passed → ${amt} CKB sent in ${ms} ms, fee 0, on-chain transactions: 0`);
    draw("Channel open · 600 CKB total");
  } else if (b.dataset.act === "close") {
    closed = true;
    say(`Channel closed → one on-chain transaction pays out: team ${ch.team} CKB, contributor ${ch.con} CKB`);
    draw("Channel closed and settled");
  } else if (b.dataset.act === "reset") reset();
});
reset();

// ----- tamper demo -----
let tampered = false;
$("tamper").addEventListener("click", () => {
  tampered = !tampered;
  $("h41").textContent = tampered ? "1d77…e0b3" : "9f2c…a17e";
  $("p42").style.cssText = tampered ? "background:var(--bad-soft);color:var(--bad)" : "";
  $("blk-1").style.borderColor = tampered ? "var(--bad)" : "";
  $("blk-2").style.borderColor = tampered ? "var(--bad)" : "";
  $("tamper").textContent = tampered ? "Undo the edit" : "Edit entry #41";
  $("tamper-msg").textContent = tampered
    ? "Entry #41 changed, so its hash changed, so entry #42 no longer points at it. The verifier reports the first broken entry."
    : "Example hashes, shortened. Press the button to see what tampering looks like.";
});
