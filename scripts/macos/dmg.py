import os

app = defines["app"]
shortcut = "Privacy & Security.inetloc"
files = [app, os.path.join("scripts", "macos", shortcut)]
hide_extensions = [shortcut]
symlinks = {"Applications": "/Applications"}
icon = os.path.join(app, "Contents", "Resources", "icon.icns")
background = defines["background"]
window_rect = ((200, 180), (600, 432))
icon_size = 96
text_size = 14
icon_locations = {"Alter.app": (140, 115), "Applications": (460, 115), shortcut: (478, 280)}
show_status_bar = show_toolbar = show_pathbar = show_sidebar = False
