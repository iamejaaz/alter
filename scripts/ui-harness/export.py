import glob
import json
import os
import sqlite3
import sys

here = os.path.dirname(os.path.abspath(__file__))
app = os.path.expanduser("~/Library/Application Support/com.ejaaz.alter")
limit = int(sys.argv[1]) if len(sys.argv) > 1 else 40

order = json.load(open(os.path.join(app, "chats", "_order.json")))[:limit]
chats = []
for cid in order:
    try:
        chats.append(json.load(open(os.path.join(app, "chats", f"{cid}.json"))))
    except (OSError, ValueError):
        pass

db = glob.glob(os.path.expanduser("~/Library/WebKit/com.ejaaz.alter/WebsiteData/Default/*/*/LocalStorage/localstorage.sqlite3"))
storage = {}
if db:
    for key, value in sqlite3.connect(db[0]).execute("select key, value from ItemTable"):
        storage[key] = value.decode("utf-16-le") if isinstance(value, bytes) else value
if "alter.settings" in storage:
    settings = json.loads(storage["alter.settings"])
    settings["apiKey"] = "sk-harness" if settings.get("apiKey") else ""
    for c in settings.get("connections", []):
        c["apiKey"] = "sk-harness" if c.get("apiKey") else ""
        c.pop("env", None)
    for key in ("mariadbRootPassword", "frappeApiKey", "frappeApiSecret", "pluginValues"):
        settings.pop(key, None)
    for c in settings.get("connectors", []):
        c.pop("headers", None)
        c.pop("env", None)
    storage["alter.settings"] = json.dumps(settings)
storage.pop("alter.localAllowed", None)

out = os.path.join(here, "data")
os.makedirs(out, mode=0o700, exist_ok=True)
for name, data in (("chats.json", chats), ("storage.json", storage)):
    path = os.path.join(out, name)
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        os.chmod(path, 0o600)
        json.dump(data, f)
print(f"Exported {len(chats)} chats and {len(storage)} settings keys to {out} (API keys replaced, other saved secrets removed).")
