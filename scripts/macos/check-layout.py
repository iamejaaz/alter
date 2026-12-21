import plistlib
import sys
from pathlib import Path

from ds_store import DSStore

root = Path(sys.argv[1])
assert (root / "Applications").readlink() == Path("/Applications")
assert (root / "Alter.app/Contents/MacOS/alter").is_file()
assert (root / ".background.tiff").stat().st_size > 0
with DSStore.open(str(root / ".DS_Store"), "r") as store:
    window = store["."]["bwsp"]
    view = store["."]["icvp"]
    assert store["."]["icvl"] == (b"type", b"icnv")
    assert window["WindowBounds"].endswith("{600, 432}}")
    assert not any(window[key] for key in ("ShowToolbar", "ShowSidebar", "ShowStatusBar"))
    assert view["backgroundType"] == 2 and view["backgroundImageAlias"]
    assert view["iconSize"] == 96 and view["arrangeBy"] == "none"
    assert store["Alter.app"]["Iloc"] == (140, 115)
    assert store["Applications"]["Iloc"] == (460, 115)
    assert store["Privacy & Security.inetloc"]["Iloc"] == (478, 280)

shortcut = root / "Privacy & Security.inetloc"
assert plistlib.loads(shortcut.read_bytes()) == {
    "URL": "x-apple.systempreferences:com.apple.preference.security?General"
}
