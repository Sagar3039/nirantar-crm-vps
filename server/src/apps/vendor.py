"""Re-copies the Firebase files the apps modules vendor unchanged (docs/vps/APPS.md), rewriting require paths only.

Usage:  python server/src/apps/vendor.py <path to the Firebase repo's functions/src>
Each vendored file gets a header and every rewritten require is marked "// VPS: was <old>".

How a require is resolved (relative specs are resolved against the Firebase file's own folder first):
  1. a Firebase file that is itself vendored (FILES)       -> its VPS copy
  2. a per-file override (FILES third column)              -> that VPS file
  3. a Firebase module with a VPS stand-in (FB_MODULES)    -> the stand-in in src/apps/fb
  4. a package name in PACKAGES (firebase-functions/...)   -> the stand-in
  5. any other relative require                            -> src/apps/fb/unavailable.cjs (only reached from code paths
                                                              the VPS replaces with injected dependencies)
"""
import os
import posixpath
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # server/src
FB = "apps/fb"
U = f"{FB}/unavailable.cjs"
EMAIL_LAYOUT = "calendars/vendor/emailLayout.cjs"
TEMPLATE = "workflows/vendor/templateRender.cjs"
ENGINE = "workflows/vendor/engine.cjs"
M = "meta/vendor"
S = "social/vendor"

# Firebase module (path under functions/src, no extension) -> VPS stand-in.
FB_MODULES = {
    "lib/admin": f"{FB}/admin.cjs",
    "lib/emailLayout": EMAIL_LAYOUT,
    "lib/notify": f"{FB}/notify.cjs",
    "lib/notifyEmail": f"{FB}/notifyEmail.cjs",
    "lib/transactionalEmail": f"{FB}/transactionalEmail.cjs",
    "lib/deliveryReason": f"{FB}/deliveryReason.cjs",
    "lib/lastActivity": f"{FB}/lastActivity.cjs",
    "lib/templateRender": TEMPLATE,
    "lib/appUrls": f"{FB}/appUrls.cjs",
    "automation/engine": ENGINE,
    "automation/runner": f"{FB}/runner.cjs",
    "mailbox": f"{FB}/mailbox.cjs",
    # WhatsApp / Meta / social planner (docs/vps/META.md)
    "lib/guard": f"{FB}/guard.cjs",
    "lib/tokenCrypto": f"{FB}/tokenCrypto.cjs",
    "lib/functionUrl": f"{FB}/functionUrl.cjs",
    "lib/rateLimit": f"{FB}/rateLimit.cjs",
    "lib/audit": f"{FB}/audit.cjs",
    "lib/credentialsStore": f"{FB}/credentialsStore.cjs",
    "lib/connectionLost": f"{FB}/connectionLost.cjs",
    "billing/hooks": f"{FB}/billingHooks.cjs",
    "smsWebhooks": f"{FB}/smsWebhooks.cjs",
    "conversations/storage": f"{FB}/conversationsStorage.cjs",
    "leadAds/webhook": f"{FB}/leadAdsWebhook.cjs",
    "growth/aiAgents": "aiAgents/vendor/aiAgents.cjs",
}
PACKAGES = {
    "firebase-functions/logger": f"{FB}/logger.cjs",
    "firebase-functions/v2/https": f"{FB}/https.cjs",
    "firebase-functions/v2/firestore": f"{FB}/https.cjs",
    "firebase-functions/v2/scheduler": f"{FB}/scheduler.cjs",
}
# whatsapp / bulk sends render merge tags with loadMergeContext (the VPS one reads PostgreSQL)
WA_RENDER = {"lib/templateRender": f"{FB}/templateRender.cjs"}

SOCIAL = ["ai", "api", "config", "connections", "credentials", "errors", "features", "http", "invite", "model", "posts", "publisher", "store"]
NETWORKS = ["bluesky", "google", "index", "linkedin", "meta", "pinterest", "threads", "tiktok"]

# (firebase path, vps path, { firebase module: vps path } overrides)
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
    # Media Storage "Download as zip" on the VPS (src/files/mediaZip.js)
    ("media/model.js", "files/vendor/mediaModel.cjs", {}),
    ("media/zipStream.js", "files/vendor/zipStream.cjs", {}),
    # Media Storage outside sources on the VPS (src/files/mediaLibrary.js): link import (SSRF-checked), Pexels, OpenAI,
    # Google Drive, Canva
    ("media/remote.js", "files/vendor/mediaRemote.cjs", {"automation/netGuard": "workflows/vendor/netGuard.cjs"}),
    ("media/providers.js", "files/vendor/mediaProviders.cjs", {}),
    # Platform Settings > Overview facts (platformHealth on the VPS: src/ops/platformHealth.js)
    ("agency/health.js", "ops/vendor/health.cjs", {}),
    # Inbound e-mail MIME parsing (SES receiving, Gmail / Outlook sync on the VPS: src/email/inbound.js)
    ("lib/inboundMime.js", "email/vendor/inboundMime.cjs", {}),
    ("conversations/helpers.js", "liveChat/vendor/helpers.cjs", {}),
    ("conversations/liveChatHelpers.js", "liveChat/vendor/liveChatHelpers.cjs", {}),
    ("conversations/liveChat.js", "liveChat/vendor/liveChat.cjs", {}),
    ("growth/aiAgents.js", "aiAgents/vendor/aiAgents.cjs", {}),
    # Facebook Messenger / Instagram DMs (conversations/meta*), lead-ads helpers of the shared connect flow
    ("conversations/meta/graph.js", f"{M}/meta/graph.cjs", {}),
    ("conversations/meta/config.js", f"{M}/meta/config.cjs", {}),
    ("conversations/meta/store.js", f"{M}/meta/store.cjs", {}),
    ("conversations/meta/connect.js", f"{M}/meta/connect.cjs", {}),
    ("conversations/meta/webhook.js", f"{M}/meta/webhook.cjs", {}),
    ("conversations/meta/send.js", f"{M}/meta/send.cjs", {}),
    ("conversations/meta.js", f"{M}/meta.cjs", {}),
    ("leadAds/meta.js", f"{M}/leadAdsMeta.cjs", {}),
    # Lead-ads form settings (the leadAds callable on the VPS, src/leadAds/api.js): question -> field mapping rules
    ("leadAds/fields.js", "leadAds/vendor/fields.cjs", {}),
    # Contact scoring rules (src/scoring/index.js: the Contact trigger and "Recompute scores")
    ("agency/scoring.js", "scoring/vendor/scoring.cjs", {}),
    # WhatsApp Business Platform (Meta Cloud API)
    ("conversations/whatsapp/model.js", f"{M}/whatsapp/model.cjs", {}),
    ("conversations/whatsapp/templates.js", f"{M}/whatsapp/templates.cjs", {}),
    ("conversations/whatsapp/secrets.js", f"{M}/whatsapp/secrets.cjs", {}),
    ("conversations/whatsapp/store.js", f"{M}/whatsapp/store.cjs", {}),
    ("conversations/whatsapp/cloud.js", f"{M}/whatsapp/cloud.cjs", {}),
    ("conversations/whatsapp/send.js", f"{M}/whatsapp/send.cjs", WA_RENDER),
    ("conversations/whatsapp/webhook.js", f"{M}/whatsapp/webhook.cjs", {}),
    ("conversations/whatsapp/api.js", f"{M}/whatsapp/api.cjs", WA_RENDER),
    ("automation/actions/whatsappTemplate.js", f"{M}/whatsappTemplate.cjs", {}),
    # sendChannelMessage / deliverOutbound (website chat, Facebook, Instagram); live chat sends through the VPS module
    ("conversations/channels.js", f"{M}/channels.cjs", {"conversations/liveChat": f"{FB}/liveChatSend.cjs"}),
    # Customer support + suggestions board (server/src/support; the callables are ported in support/index.js)
    ("agency/suggestionModel.js", "support/vendor/suggestionModel.cjs", {}),
    ("agency/ideas.js", "support/vendor/ideas.cjs", {}),
    ("agency/ideasTeam.js", "support/vendor/ideasTeam.cjs", {}),
    ("support/model.js", "support/vendor/model.cjs", {}),
    ("support/service.js", "support/vendor/service.cjs", {"lib/guard": "support/guardShim.cjs"}),
    # Data rights: a deleted login leaves support / the board (called by src/billing/accountDeletion.js)
    ("support/erasure.js", "support/vendor/erasure.cjs", {}),
    ("agency/ideasErasure.js", "support/vendor/ideasErasure.cjs", {}),
    # Social planner
    *[(f"social/{n}.js", f"{S}/{n}.cjs", {}) for n in SOCIAL],
    *[(f"social/networks/{n}.js", f"{S}/networks/{n}.cjs", {}) for n in NETWORKS],
]
# Data files copied as they are.
COPIES = [("social/networkRules.json", f"{S}/networkRules.json")]
# Non-require rewrites (one file): the AI caption check looks for the Anthropic SDK; the VPS calls Claude over HTTP.
EXTRA = {
    "social/ai.js": [('require.resolve("@anthropic-ai/sdk")', 'require.resolve("../../aiAgents/vendor/aiAgents.cjs") /* VPS: was require.resolve("@anthropic-ai/sdk"): Claude over HTTP */')],
}

REQ = re.compile(r'require\("([^"]+)"\)')
BY_SRC = {posixpath.splitext(s)[0]: d for s, d, _ in FILES}


def rel(from_file, target):
    r = os.path.relpath(os.path.join(ROOT, target), os.path.dirname(os.path.join(ROOT, from_file))).replace("\\", "/")
    return r if r.startswith(".") else "./" + r


def target_of(src, spec, extra):
    if spec.startswith("."):
        module = posixpath.normpath(posixpath.join(posixpath.dirname(src), spec))
        if module.endswith(".json"):
            return None
        if module in extra:
            return extra[module]
        if module in BY_SRC:
            return BY_SRC[module]
        if module + "/index" in BY_SRC:  # require("./networks") -> networks/index.js
            return BY_SRC[module + "/index"]
        return FB_MODULES.get(module, U)
    return PACKAGES.get(spec)


def main(fb_src):
    for src, dst, extra in FILES:
        text = open(os.path.join(fb_src, src), encoding="utf-8").read()

        def repl(m):
            spec = m.group(1)
            if spec.startswith("node:") or spec in ("crypto",):
                return m.group(0)
            target = target_of(src, spec, extra)
            if not target:
                return m.group(0)
            return f'require("{rel(dst, target)}") /* VPS: was {spec} */'

        out = REQ.sub(repl, text)
        for old, new in EXTRA.get(src, []):
            if old not in out:
                raise SystemExit(f"{src}: expected text not found: {old}")
            out = out.replace(old, new)
        header = (f"/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/{src}.\n"
                  " * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */\n")
        path = os.path.join(ROOT, dst)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w", encoding="utf-8", newline="\n").write(header + out)
        print("vendored", dst)
    for src, dst in COPIES:
        path = os.path.join(ROOT, dst)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        shutil.copyfile(os.path.join(fb_src, src), path)
        print("copied", dst)


if __name__ == "__main__":
    main(sys.argv[1])
