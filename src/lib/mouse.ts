let at = "";
let moved = false;

window.addEventListener("mousemove", e => {
  const now = `${e.screenX},${e.screenY}`;
  moved = !!at && now !== at;
  at = now;
}, true);

export const mouseMoved = () => moved;
