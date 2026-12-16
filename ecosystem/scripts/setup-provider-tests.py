#!/usr/bin/env python3
"""Save only test-specific inputs in the user's macOS login Keychain."""
import ctypes as c
from getpass import getpass
import re
import sys

ACCOUNT = b"kujo-cms-test"
FIELDS = (
    ("stripe", "Stripe sandbox secret key", r"sk_test_[a-zA-Z0-9_]{12,200}"),
    ("resend", "Resend sending key", r"re_[A-Za-z0-9_-]{12,200}"),
    ("inbox", "Your Resend account email address", r"[a-zA-Z0-9_+.-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}"),
)


def save(name, value):
    # Keep secrets out of argv, environment, the clipboard history of this
    # program and shell logs. Change only entries in our own test namespace.
    lib = c.CDLL("/System/Library/Frameworks/Security.framework/Security")
    core = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    service = ("kujo-cms-test-" + name).encode()
    data = value.encode()
    target = (None, len(service), service, len(ACCOUNT), ACCOUNT)
    item = c.c_void_p()
    status = lib.SecKeychainFindGenericPassword(*target, None, None, c.byref(item))
    if status == -25300:
        status = lib.SecKeychainAddGenericPassword(*target, len(data), data, None)
    elif status == 0:
        try:
            status = lib.SecKeychainItemModifyAttributesAndData(item, None, len(data), data)
        finally:
            core.CFRelease(item)
    if status:
        raise SystemExit(f"Keychain did not save {name} (OSStatus {status}).")


def main():
    if sys.platform != "darwin" or not sys.stdin.isatty():
        raise SystemExit("Open this helper in Terminal on your Mac.")
    print("Kujo CMS provider tests. Input is hidden. Return skips a field without changing it.")
    print("Use a Stripe sandbox key and a dedicated Resend key. Only use your own inbox.")
    for name, label, pattern in FIELDS:
        while True:
            value = getpass(label + ": ").strip()
            if not value:
                break
            if not re.fullmatch(pattern, value):
                print("Unexpected format. Try again or press Return to skip.")
                continue
            save(name, value)
            print("Saved " + name + " in Keychain.")
            break
    print("Setup finished. No external requests were made. Return to the chat to run the tests.")


if __name__ == "__main__":
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        raise SystemExit("Stopped.")
