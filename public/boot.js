(function () {
  var root = document.documentElement;
  try {
    var theme = localStorage.getItem("alter.theme");
    if (theme !== "light" && theme !== "dark") theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    root.setAttribute("data-theme", theme);
    var size = Number(localStorage.getItem("alter.textSize"));
    root.style.fontSize = ([14, 16, 18, 20].indexOf(size) < 0 ? 16 : size) + "px";
    var width = Number(localStorage.getItem("alter.sidebarWidth"));
    root.style.setProperty("--boot-list", localStorage.getItem("alter.sidebarHidden") === "1" ? "0px" : (width >= 220 && width <= 440 ? width : 272) + "px");
  } catch (e) {}
})();
