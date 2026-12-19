// Buttons sink a little when pressed. On the three big steps (sign in, setup, connect Claude) the little ball
// rolls in and becomes a tick first, then the click does its job. Everything else acts straight away.
{
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const BIG = "#btn-signin, #setup-form [type=submit], #claude-how [type=submit]";
  addEventListener(
    "click",
    (e) => {
      const b = e.target.closest?.("button.btn");
      if (!b || !e.isTrusted || still.matches) return;
      if (!b.matches(BIG)) {
        b.classList.remove("hit");
        void b.offsetWidth; // restart the press if it's clicked twice
        b.classList.add("hit");
        return;
      }
      if (b.form && !b.form.checkValidity()) return; // let the form point out what's missing
      e.preventDefault();
      e.stopImmediatePropagation();
      if (b.matches(".ball")) return;
      b.classList.add("ball");
      setTimeout(() => {
        b.classList.remove("ball");
        if (b.isConnected) b.click();
      }, 820);
    },
    true
  );
  addEventListener("animationend", (e) => e.animationName === "press" && e.target.classList.remove("hit"));
}
