"""Re-copies the Firebase files the apps modules vendor unchanged (docs/vps/APPS.md), rewriting require paths only.

Usage:  python server/src/apps/vendor.py <path to the Firebase repo's functions/src>
Each vendored file gets a header and every rewritten require is marked "// VPS: was <old>".
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # server/src
FB = "apps/fb"
U = f"{FB}/unavailable.cjs"
EMAIL_LAYOUT = "calendars/vendor/emailLayout.cjs"
TEMPLATE = "workflows/vendor/templateRender.cjs"
ENGINE = "workflows/vendor/engine.cjs"

# (firebase path, vps path, { require spec: vps path relative to server/src })
COMMON = {
    "../lib/admin": f"{FB}/admin.cjs", "./admin": f"{FB}/admin.cjs",
    "../lib/emailLayout": EMAIL_LAYOUT, "./emailLayout": EMAIL_LAYOUT,
    "../lib/notify": f"{FB}/notify.cjs",
    "../lib/notifyEmail": f"{FB}/notifyEmail.cjs",
    "../lib/transactionalEmail": f"{FB}/transactionalEmail.cjs", "./transactionalEmail": f"{FB}/transactionalEmail.cjs",
    "../lib/deliveryReason": f"{FB}/deliveryReason.cjs",
    "../lib/lastActivity": f"{FB}/lastActivity.cjs",
    "../lib/templateRender": TEMPLATE,
    "firebase-functions/logger": f"{FB}/logger.cjs",
    "../automation/engine": ENGINE,
    "../lib/appUrls": f"{FB}/appUrls.cjs",
    "firebase-functions/v2/https": f"{FB}/https.cjs",
    "firebase-functions/v2/firestore": f"{FB}/https.cjs",
    "../mailbox": f"{FB}/mailbox.cjs",
    "../automation/runner": f"{FB}/runner.cjs",
    "../conversations/helpers": "liveChat/vendor/helpers.cjs",
}
FILES = [
    ("lib/transactionalEmail.js", f"{FB}/transactionalEmail.cjs", {}),
    ("lib/deliveryReason.js", f"{FB}/deliveryReason.cjs", {}),
    ("lib/notifyEmail.js", f"{FB}/notifyEmail.cjs", {}),
    ("documents/model.js", "documents/vendor/model.cjs", {}),
    ("documents/messages.js", "documents/vendor/messages.cjs", {}),
    ("documents/context.js", "documents/vendor/context.cjs", {}),
    ("documents/send.js", "documents/vendor/send.cjs", {}),
    ("documents/sign.js", "documents/vendor/sign.cjs", {}),
    ("documents/sweep.js", "documents/vendor/sweep.cjs", {}),
    ("documents/public.js", "documents/vendor/public.cjs", {}),
    ("documents/paymentSync.js", "documents/vendor/paymentSync.cjs", {}),
    ("conversations/helpers.js", "liveChat/vendor/helpers.cjs", {}),
    ("conversations/liveChatHelpers.js", "liveChat/vendor/liveChatHelpers.cjs", {}),
    ("conversations/liveChat.js", "liveChat/vendor/liveChat.cjs", {}),
    ("growth/aiAgents.js", "aiAgents/vendor/aiAgents.cjs", {}),
]

REQ = re.compile(r'require\("([^"]+)"\)')


def rel(from_file, target):
    r = os.path.relpath(os.path.join(ROOT, target), os.path.dirname(os.path.join(ROOT, from_file))).replace("\\", "/")
    return r if r.startswith(".") else "./" + r


def main(fb_src):
    for src, dst, extra in FILES:
        text = open(os.path.join(fb_src, src), encoding="utf-8").read()
        mapping = {**COMMON, **extra}
        siblings = {os.path.splitext(os.path.basename(s))[0]: d for s, d, _ in FILES if os.path.dirname(s) == os.path.dirname(src)}

        def repl(m):
            spec = m.group(1)
            if spec.startswith("node:") or spec in ("crypto",):
                return m.group(0)
            if spec.startswith("./") and spec[2:] in siblings:
                target = siblings[spec[2:]]
            elif spec in mapping:
                target = mapping[spec]
            elif spec.startswith("."):
                target = U  # Firebase-only module: only reached from code paths the VPS does not use (overridden deps)
            else:
                return m.group(0)
            return f'require("{rel(dst, target)}") /* VPS: was {spec} */'

        out = REQ.sub(repl, text)
        header = (f"/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/{src}.\n"
                  " * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */\n")
        path = os.path.join(ROOT, dst)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w", encoding="utf-8", newline="\n").write(header + out)
        print("vendored", dst)


if __name__ == "__main__":
    main(sys.argv[1])
