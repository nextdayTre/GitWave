const panels = new Map([
  ["browser", "browser"], ["rack", "rack"], ["depth", "stageViewport"], ["calendar", "calendar"],
]);
let finishPrevious;

function surface(mode, query) {
  if (mode === "depth") return document.getElementById("wave");
  if (mode !== "rack") return null;
  return [...document.querySelectorAll(".module")].find(card => card.dataset.query === query)
    ?.querySelector(".module-wave");
}

// Capture geometry while the outgoing tab still has its normal layout.
// The caller paints the destination synchronously, then starts the animations.
export function prepareViewTransition(stage, from, to, query, animate) {
  finishPrevious?.();
  if (!animate || !panels.has(from) || !panels.has(to)) return;
  if ([from, to].includes("depth") && [from, to].includes("calendar")) return;
  const outgoing = document.getElementById(panels.get(from));
  const incoming = document.getElementById(panels.get(to));
  const bounds = stage.getBoundingClientRect();
  const box = outgoing.getBoundingClientRect();
  const display = getComputedStyle(outgoing).display;
  const direction = [...panels.keys()].indexOf(to) > [...panels.keys()].indexOf(from) ? 1 : -1;
  const pair = [from, to];
  const source = pair.includes("rack") && pair.includes("depth") ? surface(from, query) : null;
  const start = source?.getBoundingClientRect();
  let wave;
  if (start?.width && start.height && start.right > bounds.left && start.left < bounds.right) {
    wave = document.createElement("canvas");
    wave.width = source.width;
    wave.height = source.height;
    wave.getContext("2d").drawImage(source, 0, 0);
    wave.className = "travelling-wave";
    wave.setAttribute("aria-hidden", "true");
  }

  return () => {
    const timing = { duration: 420, easing: "cubic-bezier(.23,.72,.25,1)", fill: "both" };
    const animations = [];
    function place(node, rect) {
      node.style.left = (rect.left - bounds.left) + "px";
      node.style.top = (rect.top - bounds.top) + "px";
      node.style.width = rect.width + "px";
      node.style.height = rect.height + "px";
    }
    const oldStyle = outgoing.getAttribute("style");
    outgoing.classList.add("view-leaving");
    outgoing.style.setProperty("--leaving-display", display);
    outgoing.inert = true;
    place(outgoing, box);
    animations.push(outgoing.animate([
      { opacity: 1, transform: "none" },
      { opacity: 0, transform: `perspective(1200px) translateX(${-direction * 3}%) rotateY(${direction * 6}deg) scale(.95)` },
    ], timing));
    animations.push(incoming.animate([{ opacity: 0 }, { opacity: 1 }], timing));

    const end = wave && surface(to, query)?.getBoundingClientRect();
    if (end?.width && end.height && end.right > bounds.left && end.left < bounds.right) {
      stage.append(wave);
      place(wave, start);
      const movement = `translate(${end.left - start.left}px,${end.top - start.top}px) scale(${end.width / start.width},${end.height / start.height})`;
      animations.push(wave.animate([
        { transform: "none", opacity: 1 },
        { transform: movement, opacity: 0 },
      ], timing));
    }
    const cleanup = () => {
      if (finishPrevious !== cleanup) return;
      finishPrevious = undefined;
      for (const animation of animations) animation.cancel();
      wave?.remove();
      outgoing.classList.remove("view-leaving");
      outgoing.inert = false;
      if (oldStyle === null) outgoing.removeAttribute("style");
      else outgoing.setAttribute("style", oldStyle);
    };
    finishPrevious = cleanup;
    animations[0].finished.then(cleanup, cleanup);
  };
}
