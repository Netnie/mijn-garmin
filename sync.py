"""Haalt je eigen Garmin-data op en schrijft ze versleuteld weg.

- Enkel Garmins officiële client, enkel lezen.
- Alles wordt met AES-256-GCM versleuteld voor het op schijf komt.
- De logboeken van een publieke repo zijn publiek: hier wordt dus nooit een
  waarde, datum of foutmelding van Garmin afgedrukt, enkel "ok" of "mislukt".
"""
import argparse
import base64
import json
import logging
import os
import secrets
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ITER = 1_000_000
MIN_PASSWORD = 16
HISTORY_DAYS = 365
REFRESH_DAYS = 10
CHUNK = 28
SITE = Path(__file__).parent / "site"


def stop(msg):
    print(f"::error::{msg}")
    sys.exit(1)


# ---------- versleuteling ----------
def derive(password, salt, iterations=ITER):
    return PBKDF2HMAC(hashes.SHA256(), 32, salt, iterations).derive(password.encode())


def encrypt(obj, password, salt=None):
    salt, iv = salt or secrets.token_bytes(16), secrets.token_bytes(12)
    raw = json.dumps(obj, separators=(",", ":")).encode()
    raw += b" " * (-len(raw) % 65536)  # grootte verraadt zo niet hoeveel er nieuw is
    b = lambda x: base64.b64encode(x).decode()
    return {"v": 1, "iter": ITER, "salt": b(salt), "iv": b(iv),
            "data": b(AESGCM(derive(password, salt)).encrypt(iv, raw, None))}


def decrypt(box, password):
    d = base64.b64decode
    return json.loads(AESGCM(derive(password, d(box["salt"]), box["iter"])).decrypt(d(box["iv"]), d(box["data"]), None))


def previous(url, password):
    """Vorige versleutelde versie, zodat enkel nieuwe dagen opgehaald worden."""
    if not url:
        return {}, None
    try:
        with urllib.request.urlopen(f"{url}/data.json?t={int(time.time())}", timeout=30) as r:
            box = json.load(r)
        if box.get("iter") != ITER:
            return {}, None
        return decrypt(box, password), base64.b64decode(box["salt"])
    except InvalidTag:
        print("Wachtwoord gewijzigd: alles wordt opnieuw opgehaald.")
    except (urllib.error.URLError, ValueError, KeyError, TimeoutError):
        print("Nog geen vorige versie: volledige geschiedenis wordt opgehaald.")
    return {}, None


# ---------- hulp bij het lezen ----------
def dig(d, *path):
    for p in path:
        d = d.get(p) if isinstance(d, dict) else None
    return d


def first(*vals):
    return next((v for v in vals if v is not None), None)


def records(obj, *keys):
    """Alle geneste items met een datum en minstens één van de velden."""
    if isinstance(obj, dict):
        if isinstance(obj.get("calendarDate") or obj.get("date"), str) and any(k in obj for k in keys):
            yield (obj.get("calendarDate") or obj["date"])[:10], obj
            return
        obj = list(obj.values())
    if isinstance(obj, list):
        for v in obj:
            yield from records(v, *keys)


def sleep_fields(s):
    s = s.get("dailySleepDTO") or s
    return {"sleep": s.get("sleepTimeSeconds"), "score": first(dig(s, "sleepScores", "overall", "value"), s.get("sleepScore")),
            "deep": s.get("deepSleepSeconds"), "light": s.get("lightSleepSeconds"),
            "rem": s.get("remSleepSeconds"), "awake": s.get("awakeSleepSeconds")}


def activity(a):
    return {"id": str(a["activityId"]), "t": (a.get("startTimeLocal") or "").replace(" ", "T"),
            "type": dig(a, "activityType", "typeKey") or "other", "name": a.get("activityName") or "",
            "s": a.get("duration"), "m": a.get("distance"), "up": a.get("elevationGain"),
            "hr": a.get("averageHR"), "max": a.get("maxHR"), "kcal": a.get("calories"),
            "z": [a.get(f"hrTimeInZone_{i}") for i in range(1, 6)]}


def thin(pairs, step_ms=300_000):
    """Eén meetpunt per 5 minuten is genoeg voor een grafiek."""
    out, last = [], None
    for p in pairs or []:
        if isinstance(p, list) and len(p) >= 2 and isinstance(p[0], (int, float)):
            v = next((x for x in p[1:] if isinstance(x, (int, float)) and x > 0), None)
            if v is not None and (last is None or p[0] - last >= step_ms):
                out.append([int(p[0]), v])
                last = p[0]
    return out


class Fetcher:
    def __init__(self, client, pause=0.7):
        self.c, self.pause, self.status = client, pause, {}

    def call(self, label, fn, *a, **k):
        for attempt in range(4):
            time.sleep(self.pause)
            try:
                res = fn(*a, **k)
                self.status.setdefault(label, True)
                return res
            except Exception as e:  # één kapot onderdeel mag de rest niet stoppen
                if getattr(e, "status_code", None) == 429 and attempt < 3:
                    time.sleep(61 if self.pause else 0)
                    continue
                self.status[label] = False
                return None

    def run(self, state, today):
        days = {d: dict(v) for d, v in (state.get("days") or {}).items()}
        full = not days or state.get("incomplete")
        start = today - timedelta(days=HISTORY_DAYS if full else REFRESH_DAYS)

        def put(d, fields):
            if start.isoformat() <= d <= today.isoformat():
                clean = {k: v for k, v in fields.items() if v is not None}
                if clean:
                    days.setdefault(d, {}).update(clean)

        lo = start
        while lo <= today:
            hi = min(lo + timedelta(days=CHUNK - 1), today)
            for d, r in records(self.call("dagoverzicht", self.c.get_daily_summaries, lo, hi),
                                "restingHeartRate", "totalSteps", "heartRate", "movement", "bodyBattery", "stress"):
                put(d, {"rhr": first(r.get("restingHeartRate"), dig(r, "heartRate", "restingValue")),
                        "steps": first(r.get("totalSteps"), dig(r, "movement", "steps", "value")),
                        "stress": first(r.get("averageStressLevel"), dig(r, "stress", "avgLevel")),
                        "bbHi": first(r.get("bodyBatteryHighestValue"), dig(r, "bodyBattery", "maxValue")),
                        "bbLo": first(r.get("bodyBatteryLowestValue"), dig(r, "bodyBattery", "minValue"))})
            for d, r in records(self.call("hrv", self.c.get_daily_hrv_summaries, lo, hi), "lastNightAvg", "hrvSummary"):
                put(d, {"hrv": (r.get("hrvSummary") or r).get("lastNightAvg")})
            for d, r in records(self.call("slaap", self.c.get_daily_sleep_summaries, lo, hi),
                                "sleepTimeSeconds", "dailySleepDTO"):
                put(d, sleep_fields(r))
            for d, r in records(self.call("vo2max", self.c.get_daily_vo2_max, lo, hi), "vo2MaxPreciseValue", "vo2MaxValue"):
                put(d, {"vo2": first(r.get("vo2MaxPreciseValue"), r.get("vo2MaxValue"))})
            lo = hi + timedelta(days=1)

        for i in range(14 if full else 3):  # slaapfases per nacht
            d = today - timedelta(days=i)
            r = self.call("slaapfases", self.c.get_daily_sleep, d)
            if isinstance(r, dict):
                put(d.isoformat(), sleep_fields(r))

        acts, page, complete = {}, 0, False
        while page < 50:
            batch = self.call("activiteiten", self.c.search_activities, start=page * 100, limit=100)
            if not isinstance(batch, list):
                break
            acts.update({str(a["activityId"]): activity(a) for a in batch if a.get("activityId")})
            page += 1
            if len(batch) < 100:
                complete = True
                break
        if not complete:  # bij een fout de oude lijst behouden, niets kwijtspelen
            acts = {**{a["id"]: a for a in state.get("acts") or []}, **acts}

        curves = dict(state.get("curves") or {})
        for d in (today - timedelta(days=1), today):
            hr = self.call("hartslag", self.c.get_daily_heart_rate, d)
            bb = self.call("body battery", self.c.get_daily_body_battery, d, d)
            cur = dict(curves.get(d.isoformat()) or {})
            pts = thin(hr.get("heartRateValues")) if isinstance(hr, dict) else []
            if pts:
                cur["hr"] = pts
            for item in bb if isinstance(bb, list) else [bb]:
                pts = thin(item.get("bodyBatteryValuesArray")) if isinstance(item, dict) else []
                if pts:
                    cur["bb"] = pts
            if cur:
                curves[d.isoformat()] = cur
        curves = {k: curves[k] for k in sorted(curves)[-2:]}

        zones = self.call("hartslagzones", self.c.get_heart_rate_zones)
        zones = zones if isinstance(zones, list) else [zones] if isinstance(zones, dict) else []
        z = next((x for x in zones if x.get("sport") == "DEFAULT"), zones[0] if zones else {})
        if self.status.get("slaapfases"):  # slaap kwam dan per nacht binnen
            self.status["slaap"] = True
        core = ("dagoverzicht", "hrv", "slaap")
        return {"v": 1, "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "incomplete": bool(full and any(self.status.get(k) is False for k in core)),
                "maxHr": z.get("maxHeartRateUsed") or state.get("maxHr"),
                "days": dict(sorted(days.items())), "curves": curves,
                "acts": sorted(acts.values(), key=lambda a: a["t"], reverse=True),
                "missing": sorted(k for k, ok in self.status.items() if not ok)}


def write_site(out, box):
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(SITE, out)
    (out / "data.json").write_text(json.dumps(box))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path("_site"))
    out = ap.parse_args().out
    logging.disable(logging.CRITICAL)
    key = os.environ.get("GARMIN_PERSONAL_API_KEY", "").strip()
    password = os.environ.get("DASHBOARD_PASSWORD", "").strip()
    if not key:
        stop("Geheim GARMIN_PERSONAL_API_KEY ontbreekt (Settings > Secrets and variables > Actions).")
    if len(password) < MIN_PASSWORD:
        stop(f"Geheim DASHBOARD_PASSWORD ontbreekt of is korter dan {MIN_PASSWORD} tekens.")

    from garmin_personal_api import GarminPersonalApiClient, PersonalApiAuthenticator
    with tempfile.TemporaryDirectory() as tmp:
        try:
            token = PersonalApiAuthenticator(bearer_token_cache_file=Path(tmp) / "t.json").obtain_token(key)
        except Exception as e:
            code = getattr(e, "status_code", None)
            stop("Garmin weigert de sleutel. Verlopen of niet volledig gekopieerd?" if code in (400, 401, 403)
                 else "Garmin is nu niet bereikbaar. De volgende run probeert opnieuw.")
    owner, _, repo = os.environ.get("GITHUB_REPOSITORY", "").partition("/")
    state, salt = previous(f"https://{owner.lower()}.github.io/{repo}" if repo else None, password)
    f = Fetcher(GarminPersonalApiClient(token.access_token))
    new = f.run(state, date.today())
    for label, ok in f.status.items():
        print(f"{label}: {'ok' if ok else 'mislukt'}")
    if not any(f.status.values()):
        stop("Niets opgehaald. De vorige versie blijft online.")
    write_site(out, encrypt(new, password, salt))
    print("Klaar: versleuteld dashboard gebouwd.")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except BaseException as e:  # geen traceback: die kan persoonlijke data tonen
        stop(f"Onverwachte fout ({type(e).__name__}).")
